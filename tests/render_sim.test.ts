import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { S, compileDocument, frame, makeGpu, makeHost, restart, rsDefault, writeParams } from "./sim/fake_gpu.js";

vi.mock("../src/render/gpu/device.js", () => ({ getGpu: () => Promise.resolve(makeGpu()) }));
vi.mock("../src/graph/codegen/index.js", () => ({ compileDocument, writeParams }));

vi.setConfig({ testTimeout: 60_000 });

const { Renderer } = await import("../src/render/renderer.js");
const { RenderView } = await import("../src/render/view.js");

// device losses and failed builds are part of the tests
const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
afterAll(() => quiet.mockRestore());

beforeEach(() => {
  restart();
  S.exact = false;
  S.shadows = false;
  S.cost = (k: string) => ({ msPerMpx: k === "path" ? 100 : 12, iters: k === "path" ? 200 : 60 });
  S.buildMs = () => 300;
  S.buildFails = () => false;
});

function setup(opts: { rs?: object; w?: number; h?: number } = {}) {
  const rs: any = { ...rsDefault(), ...opts.rs };
  const doc: any = { renderSettings: rs, hash: "A", param: 1 };
  const r: any = new Renderer(() => doc);
  const host = makeHost(opts.w ?? 953, opts.h ?? 1473);
  const v: any = new RenderView(host, () => r.kick());
  r.addView(v);
  return { rs, doc, r, host, v };
}

const frames = async (n: number) => {
  for (let i = 0; i < n; i++) {
    await frame();
  }
};

describe("the preview in a path traced view", () => {
  it("covers the canvas from the first frame after a code change", async () => {
    // few iterations make for a worst case far above the usual one, which slows the growth
    const costs: [number, number][] = [[2, 60], [5, 4], [5, 60], [12, 60], [25, 10], [80, 60], [400, 60]];
    for (const [cost, iters] of costs) {
      restart();
      S.cost = (k: string) => ({ msPerMpx: k === "path" ? 100 : cost, iters: k === "path" ? 200 : iters });
      const { v, r, host, doc } = setup();
      await frames(200);
      for (const hash of ["A", "B", "A"]) {
        if (doc.hash !== hash) {
          doc.hash = hash;
          r.kick();
          await frames(200);
        }
        expect(v.warming).toBe(false);
        for (let i = 0; i < 12; i++) {
          host.camera.yaw += 0.01;
          r.kick();
          await frame();
          expect(v.lowKind, `cost ${cost}`).toBe("preview");
          expect(S.disp.bg, `cost ${cost} hash ${hash} frame ${i} scale ${v.scale}`).toBe(0);
        }
        await frames(30);
      }
    }
    expect([...S.errors]).toEqual([]);
  });

  it("keeps a finished image when its kernel arrives", async () => {
    S.cost = (k: string) => ({ msPerMpx: k === "path" ? 60 : 12, iters: k === "path" ? 200 : 60 });
    S.buildMs = (k: string) => (k === "path" ? 300 : 4000);
    const { v } = setup({ rs: { targetSamples: 16 } });
    await frames(230);
    expect(v.converged && v.denoiseState === "done").toBe(true);
    const seed = v.seed;
    await frames(150);
    expect(v.warming).toBe(false);
    expect(v.seed).toBe(seed);
    expect(v.denoiseState).toBe("done");
    expect(S.disp.den).toBe(1);
  });

  it("takes over an orbit without a gap", async () => {
    S.buildMs = (k: string) => (k === "path" ? 300 : 1500);
    const { v, host, r } = setup();
    await frames(80);
    const kinds: string[] = [];
    for (let i = 0; i < 90; i++) {
      host.camera.yaw += 0.01;
      r.kick();
      await frame();
      expect(S.disp.bg, `frame ${i} ${v.lowKind}`).toBe(0);
      if (kinds.at(-1) !== v.lowKind) {
        kinds.push(v.lowKind);
      }
    }
    expect(kinds).toEqual(["path", "preview"]);
  });

  it("doesn't trust the path tracer's cost from another view", async () => {
    let cheap = true;
    S.cost = (k: string) => (k === "preview" ? { msPerMpx: 12, iters: 60 } : cheap ? { msPerMpx: 10, iters: 15 } : { msPerMpx: 300, iters: 450 });
    const { v, host, r } = setup({ rs: { maxBounces: 8 } });
    await frames(200);
    expect(v.tile).toBe(64);
    cheap = false;
    for (let i = 0; i < 10; i++) {
      host.camera.yaw += 0.01;
      r.kick();
      await frame();
    }
    S.log = [];
    await frames(60);
    const worst = Math.max(...S.log.filter((l: any) => l.kind === "path").map((l: any) => l.ms));
    expect(worst).toBeLessThan(30);
  });

  it("is warmed up to the end without any input", async () => {
    // a low cost with a high worst case takes the most dispatches
    S.cost = (k: string) => (k === "path" ? { msPerMpx: 2, iters: 200 } : { msPerMpx: 20, iters: 2 });
    const { v, r } = setup({ rs: { targetSamples: 1 }, w: 3840, h: 2160 });
    await frames(900);
    expect(r.looping).toBe(false);
    expect(v.converged).toBe(true);
    expect(v.warming).toBe(false);
  });

  it("stays with the path tracer when its kernel doesn't build, and goes idle", async () => {
    S.buildFails = (k: string) => k === "preview";
    const { v, r, host } = setup({ rs: { targetSamples: 2 } });
    await frames(300);
    expect(v.converged).toBe(true);
    expect(r.looping).toBe(false);
    host.camera.yaw += 0.01;
    r.kick();
    await frames(2);
    expect(v.lowKind).toBe("path");
  });

  it("has room to warm up on odd and tiny canvases", async () => {
    S.shadows = true;
    for (const [w, h] of [[1, 1], [1, 3], [3, 1], [1, 63], [2, 5], [17, 1], [33, 31], [65, 129]]) {
      restart();
      const { v, host, r } = setup({ w, h, rs: { targetSamples: 2 } });
      await frames(150);
      host.camera.yaw += 0.01;
      r.kick();
      await frames(60);
      expect(v.converged, `${w}x${h}`).toBe(true);
      expect([...S.errors], `${w}x${h}`).toEqual([]);
    }
  });
});

describe("a lost device", () => {
  it("that's lost again while starting is started again", async () => {
    for (let lostAt = 1; lostAt <= 4; lostAt++) {
      restart();
      const { r, v } = setup({ rs: { targetSamples: 2 }, w: 200, h: 100 });
      await frames(100);
      const first = S.device;
      let waits = 0;
      // starting up waits for the empty queue three times
      S.onWait = (dev: any) => {
        if (dev !== first && ++waits === lostAt) {
          dev.lose();
        }
      };
      first.lose();
      await frames(500);
      expect(r.gpuState, `lost at wait ${lostAt}`).toBe("ready");
      expect(r.res !== undefined && v.attached).toBe(true);
      expect(r.looping).toBe(false);
      expect(v.converged).toBe(true);
      expect([...S.errors]).toEqual([]);
    }
  });

  it("during a warm-up doesn't stop the next one", async () => {
    const { r, v, host } = setup({ rs: { targetSamples: 2 } });
    for (let i = 0; i < 300 && !(v.warming && v.warmup.waiting); i++) {
      await frame();
    }
    expect(v.warmup.waiting).toBe(true);
    S.device.lose();
    await frames(400);
    expect(v.warming).toBe(false);
    host.camera.yaw += 0.01;
    r.kick();
    await frame();
    expect(v.lowKind).toBe("preview");
  });
});

it("covers the canvas with the low stage before it path traces a heavy scene", async () => {
  S.cost = (k: string) => (k === "path" ? { fixedMs: 8, msPerMpx: 2000, iters: 90 } : { fixedMs: 6, msPerMpx: 1000, iters: 40 });
  S.buildMs = (k: string) => (k === "path" ? 100 : 100_000);
  const { v } = setup({ rs: { mode: 1, targetSamples: 1000, maxBounces: 8 } });
  for (let i = 0; i < 200 && v.stage === "low"; i++) {
    await frame();
  }
  expect(v.stage).toBe("full");
  expect(S.disp.bg).toBe(0);
});

describe("dispatches at rest", () => {
  const heavy = (k: string) => (k === "path" ? { fixedMs: 8, msPerMpx: 2000, iters: 90 } : { fixedMs: 6, msPerMpx: 1000, iters: 40 });
  const recent = () => S.log.slice(-40).filter((x: any) => x.stage === "full" && x.kind === "path");
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;

  it("are larger than the budget where that's efficient, and not while there's input", async () => {
    S.cost = heavy;
    const { v, r } = setup({ rs: { mode: 1, targetSamples: 1000, maxBounces: 8 } });
    await frames(400);
    expect(v.stage).toBe("full");
    expect(mean(recent().map((x: any) => x.px))).toBeGreaterThan(2000);
    expect(Math.max(...recent().map((x: any) => x.ms))).toBeLessThan(35);
    for (let i = 0; i < 60; i++) {
      r.lastActivity = S.clock;
      await frame();
    }
    expect(recent().length).toBeGreaterThan(10);
    expect(mean(recent().map((x: any) => x.px))).toBeLessThan(1500);
    expect([...S.errors]).toEqual([]);
  });

  it("share the limit among the views that render", async () => {
    S.cost = () => ({ fixedMs: 16, msPerMpx: 500, iters: 400 });
    const { r } = setup({ rs: { mode: 1, targetSamples: 1000, maxBounces: 8 }, w: 600, h: 600 });
    const two: any = new RenderView(makeHost(600, 600), () => r.kick());
    r.addView(two);
    await frames(600);
    expect(recent().length).toBeGreaterThan(10);
    expect(Math.max(...recent().map((x: any) => x.px))).toBeLessThan(5000);
    r.removeView(two);
    await frames(300);
    expect(Math.max(...recent().map((x: any) => x.px))).toBeGreaterThan(8000);
    expect([...S.errors]).toEqual([]);
  });

  it("stay small while another view moves, and are measured again after a reset", async () => {
    S.cost = () => ({ fixedMs: 8, msPerMpx: 500, iters: 400 });
    const { r, v } = setup({ rs: { mode: 1, targetSamples: 1000, maxBounces: 8 }, w: 640, h: 640 });
    const host = makeHost(320, 320);
    r.addView(new RenderView(host, () => r.kick()));
    await frames(300);
    expect(v.ests.path.size.count).toBeGreaterThan(0);
    for (let i = 0; i < 60; i++) {
      // not even a kick, which would count as activity
      host.camera.yaw += 0.01;
      await frame();
    }
    const px = S.log.slice(-60).filter((x: any) => x.w === 640 && x.stage === "full" && x.px !== undefined);
    expect(px.length).toBeGreaterThan(5);
    expect(Math.max(...px.map((x: any) => x.px))).toBeLessThan(4100);
    v.reset(S.clock, { ms: 10, worstMs: 250 }, false);
    expect(v.ests.path.size.count).toBe(0);
  });

  it("don't choose the scale of a reset that came without input", async () => {
    for (const fixedMs of [0, 2]) {
      restart();
      S.cost = (k: string) => (k === "path" ? { fixedMs, msPerMpx: 100, iters: 200 } : { fixedMs, msPerMpx: 80, iters: 60 });
      const { v, r, host } = setup();
      await frames(300);
      for (let i = 0; i < 30; i++) {
        host.camera.yaw += 0.01;
        r.kick();
        await frame();
        expect(v.lowKind).toBe("preview");
        expect(S.disp.bg, `fixed ${fixedMs} frame ${i} scale ${v.scale}`).toBe(0);
      }
    }
  });
});

describe("half resolution", () => {
  it("traces a quarter of the pixels and covers the canvas, at any size", async () => {
    for (const [w, h] of [[953, 1473], [1, 1], [3, 1], [65, 129], [2, 2]]) {
      restart();
      const { rs, v, r } = setup({ rs: { resolution: 1 }, w, h });
      await frames(120);
      expect([v.width, v.height, v.pixelScale], w + "x" + h).toEqual([Math.ceil(w / 2), Math.ceil(h / 2), 2]);
      expect(S.disp.bg, w + "x" + h).toBe(0);
      rs.resolution = 0;
      r.kick();
      await frames(120);
      expect([v.width, v.height, v.pixelScale], w + "x" + h).toEqual([w, h, 1]);
      expect(S.disp.bg).toBe(0);
    }
    expect([...S.errors]).toEqual([]);
  });
});

/** Random events on small canvases; every sample must land where it belongs. */
describe("random events", () => {
  for (let run = 1; run <= 24; run++) {
    it(`run ${run}`, async () => {
      let seed = run * 7919;
      const ri = (n: number) => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return Math.floor((((seed >>> 8) & 0xffffff) / 0x1000000) * n);
      };
      S.exact = true;
      S.shadows = true;
      const unit = [5, 20, 200][ri(3)];
      const times: Record<string, number> = { A: 1, B: 7, C: 49, D: 343 };
      S.cost = (k: string, h: string) => ({ msPerMpx: unit * times[h] * (k === "path" ? 10 : 1), iters: k === "path" ? 300 : 60 });
      const ms: Record<string, number> = {};
      const fails: Record<string, boolean> = {};
      S.buildMs = (k: string, h: string) => (ms[k + h] ??= [5, 50, 400, 2000][ri(4)]);
      S.buildFails = (k: string, h: string) => (fails[k + h] ??= ri(100) < 8);

      const { rs, doc, r, v: first } = setup({ w: 1 + ri(150), h: 1 + ri(150), rs: { mode: ri(2), targetSamples: 1 + ri(6), previewSamples: 1 + ri(40) } });
      const views: any[] = [first];
      if (ri(5) < 2) {
        const v: any = new RenderView(makeHost(1 + ri(150), 1 + ri(150)), () => r.kick());
        r.addView(v);
        views.push(v);
      }
      let losses = 0;
      for (let i = 0; i < 250; i++) {
        const v = views[ri(views.length)];
        const events: (() => unknown)[] = [
          () => (rs.mode ^= 1),
          () => (rs.resolution ^= 1),
          () => (rs.debugView = ri(3)),
          () => (doc.hash = "ABCD"[ri(4)]),
          () => doc.param++,
          () => {
            v.host.canvas.width = 1 + ri(150);
            v.host.canvas.height = 1 + ri(150);
          },
          () => (rs.maxBounces = 1 + ri(20)),
          () => (rs.targetSamples = 1 + ri(6)),
          () => (rs.denoise = !rs.denoise),
          () => (rs.exposure = ri(3)),
          () => (rs.aoStrength = [0.2, 0.6, 1][ri(3)]),
          () => (rs.previewSamples = 1 + ri(40)),
          () => losses < 2 && ri(3) === 0 && (losses++, S.device.lose()),
          () => ri(3) === 0 && (r.views.has(v) ? r.removeView(v) : r.addView(v)),
        ];
        const e = ri(40);
        if (e < events.length) {
          events[e]();
          r.kick();
        } else if (e < 20) {
          for (let k = 0; k < 8; k++) {
            v.host.camera.yaw += 0.01;
            r.kick();
            await frame();
          }
        }
        await frame();
        for (const x of views) {
          const live = r.scene.live;
          if (r.views.has(x) && live !== undefined && x.seenHash === live.hash) {
            for (const k of ["preview", "path"] as const) {
              const m = x.ests[k].msPerMpx;
              if (m !== undefined) {
                expect(m / S.cost(k, live.hash).msPerMpx).toBeCloseTo(1, 1);
              }
            }
          }
        }
      }
      rs.debugView = 0;
      views.forEach((v) => r.views.has(v) || r.addView(v));
      r.kick();
      for (let i = 0, last = 0; i < 4000 && (i - last <= 5 || S.timers.length > 0); i++) {
        if (await frame()) {
          last = i;
        }
      }
      expect(r.looping).toBe(false);
      expect([...S.errors]).toEqual([]);
      for (const v of views) {
        if (r.scene.live !== undefined) {
          expect(v.converged).toBe(true);
          expect(v.warming).toBe(false);
        } else {
          expect(r.scene.state).toBe("error");
        }
      }
    });
  }
});
