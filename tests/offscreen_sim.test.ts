import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { S, compileDocument, frame, makeGpu, makeHost, restart, rsDefault, writeParams } from "./sim/fake_gpu.js";

/* The pictures that tools ask for, on the fake GPU. */

const gpu = { now: undefined as any };
vi.mock("../src/render/gpu/device.js", () => ({ getGpu: () => Promise.resolve((gpu.now ??= makeGpu())) }));
vi.mock("../src/graph/codegen/index.js", () => ({ compileDocument, writeParams }));

const { OffscreenRenderer } = await import("../src/render/offscreen.js");

const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
vi.stubGlobal("document", { createElement: () => makeHost(0, 0).canvas });
afterAll(() => {
  quiet.mockRestore();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  restart();
  gpu.now = undefined;
  S.exact = false;
  S.shadows = false;
  S.cost = (k: string) => ({ msPerMpx: k === "path" ? 100 : 12, iters: k === "path" ? 200 : 60 });
  S.buildMs = () => 300;
  S.buildFails = () => false;
});

function settings(rs: object = {}): any {
  const s: any = { ...rsDefault(), previewSamples: 4, targetSamples: 2, ...rs };
  return Object.assign(s, { copy: () => settings(s) });
}

const camera = () => makeHost(1, 1).camera;
const picture = (debugView = 0) => ({ camera: camera(), debugView });
const never = () => {};

/** Runs the fake GPU until a promise settles. */
async function finish<T>(p: Promise<T>): Promise<T> {
  let settled = false;
  p.then(
    () => (settled = true),
    () => (settled = true)
  );
  for (let i = 0; i < 5000 && !settled; i++) {
    await frame();
  }
  expect(settled).toBe(true);
  return p;
}

describe("pictures off screen", () => {
  it("are complete when they're handed over", async () => {
    const doc: any = { renderSettings: settings(), hash: "A", param: 1 };
    const seen: [number, number][] = [];
    await finish(new OffscreenRenderer().render(doc, [picture(), picture(), picture()], 640, 480, never, (_c, i) => seen.push([i, S.disp.bg])));
    expect(seen).toEqual([[0, 0], [1, 0], [2, 0]]);
    expect([...S.errors]).toEqual([]);
  });

  it("mix path traced ones, denoised, with debug views", async () => {
    const doc: any = { renderSettings: settings({ mode: 1, denoise: true }), hash: "A", param: 1 };
    const seen: [number, number][] = [];
    await finish(new OffscreenRenderer().render(doc, [picture(2), picture(0), picture(3)], 640, 480, never, (_c, i) => seen.push([i, S.disp.den ?? 0])));
    expect(seen).toEqual([[0, 0], [2, 0], [1, 1]]);
  });

  it("show the document that was asked for, not the one before", async () => {
    const r = new OffscreenRenderer();
    const hashes: string[] = [];
    for (const hash of ["A", "B", "A"]) {
      S.log = [];
      await finish(r.render({ renderSettings: settings(), hash, param: 1 } as any, [picture()], 320, 240, never, () => hashes.push((r as any).scene.live.hash)));
      expect(S.log.length).toBeGreaterThan(0);
    }
    expect(hashes).toEqual(["A", "B", "A"]);
  });

  it("fail when the shader doesn't build, and are tried again the next time", async () => {
    const r = new OffscreenRenderer();
    const doc = (): any => ({ renderSettings: settings(), hash: "A", param: 1 });
    S.buildFails = () => true;
    await expect(finish(r.render(doc(), [picture()], 320, 240, never, never))).rejects.toThrow("Internal renderer error");
    S.buildFails = () => false;
    await finish(r.render(doc(), [picture()], 320, 240, never, never));
  });

  it("fail when the GPU is lost or refuses the work", async () => {
    const doc = (): any => ({ renderSettings: settings({ previewSamples: 4096 }), hash: "A", param: 1 });
    const drawn: number[] = [];
    let steps = 0;
    const lose = () => void (++steps === 4 && gpu.now.device.lose());
    await expect(finish(new OffscreenRenderer().render(doc(), [picture()], 640, 480, lose, (_c, i) => drawn.push(i)))).rejects.toThrow("The GPU was lost");
    gpu.now = makeGpu();
    let scopes = 0;
    gpu.now.device.popErrorScope = async () => (++scopes % 2 === 0 ? { message: "too big" } : null);
    await expect(finish(new OffscreenRenderer().render(doc(), [picture()], 640, 480, never, (_c, i) => drawn.push(i)))).rejects.toThrow("too little memory");
    expect(drawn).toEqual([]);
  });

  it("stop when the caller gives up", async () => {
    let steps = 0;
    const check = () => {
      if (++steps > 3) {
        throw new Error("enough");
      }
    };
    await expect(finish(new OffscreenRenderer().render({ renderSettings: settings({ previewSamples: 4096 }), hash: "A", param: 1 } as any, [picture()], 640, 480, check, never))).rejects.toThrow("enough");
  });
});
