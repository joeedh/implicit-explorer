import { describe, expect, it } from "vitest";
import { BlueMethod, DebugView, RenderMode } from "../src/core/document/render_enums.js";
import { RenderSettings } from "../src/core/document/render_settings.js";
import { OrbitCamera } from "../src/render/camera.js";
import { FILTER_PASSES, STRIP_PIXELS, denoiseSteps, sameKey, sameSamples } from "../src/render/denoise_model.js";
import { MIN_ROUGHNESS, buildEnergyTable, ggxEnergy, lookupEnergy } from "../src/render/energy_table.js";
import { FrameUniforms } from "../src/render/frame_uniforms.js";
import { kernelKind, sampleTarget, type KernelKind } from "../src/render/kernel_kind.js";
import { PipelineCache } from "../src/render/pipeline_cache.js";

describe("kernel kind", () => {
  it("is the path tracer only in Path Trace mode without a debug view", () => {
    const rs = new RenderSettings();
    expect(kernelKind(rs)).toBe("preview");
    rs.mode = RenderMode.PATH_TRACE;
    expect(kernelKind(rs)).toBe("path");
    rs.debugView = DebugView.SLOPE;
    expect(kernelKind(rs)).toBe("preview");
    expect(sampleTarget(rs, "path")).toBe(rs.targetSamples);
    expect(sampleTarget(rs, "preview")).toBe(rs.previewSamples);
  });
});

describe("frame uniforms", () => {
  const key = (rs: RenderSettings, kind: KernelKind) => {
    const f = new FrameUniforms();
    f.pack(rs, kind, new OrbitCamera(), { base: 0, w: 320, h: 200 }, 5, true, rs.debugView);
    return f.key().join();
  };

  it("ignore the settings of the other kernel", () => {
    const changes: [keyof RenderSettings, number, KernelKind[]][] = [
      ["maxBounces", 9, ["path"]],
      ["clampIndirect", 3, ["path"]],
      ["aoStrength", 0.3, ["preview"]],
      ["debugView", DebugView.DEPTH, ["preview"]],
      ["sunAngle", 7, ["preview", "path"]],
      ["skyStrength", 2, ["preview", "path"]],
      ["targetSamples", 2, []],
      ["previewSamples", 2, []],
      ["exposure", 1, []],
    ];
    for (const [name, value, kinds] of changes) {
      for (const kind of ["preview", "path"] as const) {
        const rs = new RenderSettings();
        const before = key(rs, kind);
        (rs as unknown as Record<string, number>)[name] = value;
        expect(key(rs, kind) !== before, `${name} with ${kind}`).toBe(kinds.includes(kind));
      }
    }
  });

  it("pack the blue noise method, and the sample target only where it matters", () => {
    const pack = (set: (rs: RenderSettings) => void) => {
      const rs = new RenderSettings();
      set(rs);
      return key(rs, "path");
    };
    const blue = (rs: RenderSettings) => {
      rs.useBlue = true;
      rs.blueMethod = BlueMethod.ROTATION;
    };
    const hier = (rs: RenderSettings) => {
      rs.useBlue = true;
      rs.blueMethod = BlueMethod.HIERARCHICAL;
    };
    expect(pack(blue)).not.toBe(pack(() => {}));
    expect(pack(hier)).not.toBe(pack(blue));
    const target = (set: (rs: RenderSettings) => void) => pack((rs) => (set(rs), (rs.targetSamples = 64)));
    expect(target(hier)).not.toBe(pack(hier));
    expect(target(blue)).toBe(pack(blue));
    expect(pack((rs) => (hier(rs), (rs.targetSamples = 33)))).toBe(pack((rs) => (hier(rs), (rs.targetSamples = 64))));
  });

  it("keep their precision for the smallest sun", () => {
    const rs = new RenderSettings();
    rs.sunAngle = 0;
    const f = new FrameUniforms();
    f.pack(rs, "path", new OrbitCamera(), { base: 0, w: 320, h: 200 }, 5, true, DebugView.NONE);
    const floats = new Float32Array(f.data);
    const a = (0.05 * Math.PI) / 180;
    expect(floats[23] / Math.sin(a) ** 2).toBeCloseTo(1, 6);
    expect(floats[35] / (2 * Math.sin(a / 2) ** 2)).toBeCloseTo(1, 6);
  });
});

describe("energy table", () => {
  it("matches the integral between its entries", () => {
    const t0 = performance.now();
    const table = buildEnergyTable();
    const ms = performance.now() - t0;
    expect(ms).toBeLessThan(2000);
    let sum = 0;
    let worst = 0;
    let count = 0;
    for (let i = 0; i < 24; i++) {
      for (let j = 0; j < 24; j++) {
        const nv = Math.max(1e-3, ((i + 0.37) / 24) ** 2);
        const rough = MIN_ROUGHNESS + (1 - MIN_ROUGHNESS) * ((j + 0.61) / 24);
        const want = ggxEnergy(nv, rough * rough, 8192);
        const got = lookupEnergy(table, nv, rough);
        for (const c of [0, 1]) {
          const e = Math.abs(want[c] - got[c]);
          sum += e * e;
          count++;
          worst = Math.max(worst, e);
        }
      }
    }
    expect(Math.sqrt(sum / count)).toBeLessThan(0.0025);
    expect(worst).toBeLessThan(0.03);
  });
});

describe("denoiser model", () => {
  it("covers every row once per pass, in workgroup-sized strips", () => {
    for (const [w, h] of [[320, 200], [1920, 1080], [3840, 2160], [7, 3]]) {
      const steps = denoiseSteps(w, h);
      const passes = new Map<string, number>();
      for (const s of steps) {
        const name = `${s.stage} ${s.spacing}`;
        expect(s.y0).toBe(passes.get(name) ?? 0);
        expect(s.y0 % 8).toBe(0);
        expect((s.y1 - s.y0) * w).toBeLessThanOrEqual(STRIP_PIXELS + 8 * w);
        passes.set(name, s.y1);
      }
      expect(passes.size).toBe(FILTER_PASSES + 2);
      expect([...passes.values()].every((y) => y === h)).toBe(true);
    }
    expect(denoiseSteps(1920, 1080).length).toBe(2 * (FILTER_PASSES + 2));
    expect(denoiseSteps(1280, 720).length).toBe(FILTER_PASSES + 2);
  });

  it("alternates its buffers, and finishes from the last one written", () => {
    const steps = denoiseSteps(320, 200);
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i].from).toBe(1 - steps[i - 1].from);
    }
  });

  it("keeps showing a result at another exposure, but not of other samples", () => {
    const a = { seed: 1, rounds: 100, exposure: 0 };
    expect(sameKey(a, { ...a })).toBe(true);
    expect(sameKey(a, { ...a, exposure: 1 })).toBe(false);
    expect(sameSamples(a, { ...a, exposure: 1 })).toBe(true);
    expect(sameSamples(a, { ...a, rounds: 101 })).toBe(false);
    expect(sameSamples(a, { ...a, seed: 2 })).toBe(false);
    expect(sameSamples(undefined, a)).toBe(false);
  });
});

describe("pipeline cache", () => {
  const make = () => {
    const freed: string[] = [];
    const cache = new PipelineCache<string, string>((s) => freed.push(s));
    const build = (hash: string, kind: KernelKind) => {
      expect(cache.want(hash, kind)).toBe("missing");
      const job = cache.start();
      return { done: () => cache.finish(job, `${kind} ${hash}`, () => `params ${hash}`), fail: () => cache.fail(job, "broken"), current: () => cache.current(job) };
    };
    return { cache, freed, build };
  };

  it("keeps the old pipeline live until the wanted one is ready", () => {
    const { cache, freed, build } = make();
    build("a", "preview").done();
    expect(cache.activate()?.pipeline).toBe("preview a");
    expect(cache.activate()).toBeUndefined();
    const b = build("b", "preview");
    expect(cache.activate()).toBeUndefined();
    expect(cache.live?.hash).toBe("a");
    b.done();
    expect(cache.activate()?.shared).toBe("params b");
    expect(freed).toEqual(["params a"]);
  });

  it("goes back to a cached kernel of the live scene, sharing its params", () => {
    const { cache, freed, build } = make();
    build("a", "preview").done();
    cache.activate();
    build("a", "path").done();
    expect(cache.activate()).toMatchObject({ kind: "path", shared: "params a" });
    expect(cache.want("a", "preview")).toBe("ready");
    expect(cache.activate()).toMatchObject({ kind: "preview", shared: "params a" });
    expect(freed).toEqual([]);
  });

  it("doesn't discard a build when only the kernel changes", () => {
    const { cache, build } = make();
    const preview = build("a", "preview");
    const path = build("a", "path");
    expect(cache.want("a", "preview")).toBe("building");
    path.done();
    expect(cache.activate()).toBeUndefined();
    preview.done();
    expect(cache.activate()?.pipeline).toBe("preview a");
    expect(cache.want("a", "path")).toBe("ready");
  });

  it("builds another kernel of the wanted scene without wanting it", () => {
    const { cache, build } = make();
    build("a", "path").done();
    cache.activate();
    expect(cache.livePipeline("preview")).toBeUndefined();
    expect(cache.stateOf("preview")).toBe("missing");
    const job = cache.start("preview");
    expect(cache.state).toBe("ready");
    expect(cache.stateOf("preview")).toBe("building");
    cache.finish(job, "preview a", () => "params a again");
    expect(cache.livePipeline("preview")).toBe("preview a");
    expect(cache.activate()).toBeUndefined();

    // another scene doesn't get the old one's kernel, and its failure isn't an error
    build("b", "path").done();
    expect(cache.activate()?.shared).toBe("params b");
    expect(cache.livePipeline("preview")).toBeUndefined();
    cache.fail(cache.start("preview"), "broken");
    expect(cache.error).toBeUndefined();
    expect(cache.stateOf("preview")).toBe("failed");
  });

  it("discards a build whose code is gone", () => {
    const { cache, freed, build } = make();
    build("a", "preview").done();
    cache.activate();
    const b = build("b", "preview");
    expect(cache.want("a", "preview")).toBe("ready");
    expect(b.current()).toBe(false);
    b.done();
    expect(cache.live?.hash).toBe("a");
    expect(cache.want("b", "preview")).toBe("missing");
    expect(freed).toEqual([]);
  });

  it("drops an error once the working code is back, and retries the broken code later", () => {
    const { cache, build } = make();
    build("a", "preview").done();
    cache.activate();
    build("bad", "preview").fail();
    expect(cache.error).toBe("broken");
    expect(cache.want("bad", "preview")).toBe("failed");
    expect(cache.want("a", "preview")).toBe("ready");
    expect(cache.error).toBeUndefined();
    expect(cache.live?.hash).toBe("a");
    expect(cache.want("bad", "preview")).toBe("missing");
  });

  it("tells the kernels' failures apart", () => {
    const { cache, build } = make();
    build("a", "path").fail();
    expect(cache.error).toBe("broken");
    build("a", "preview").done();
    expect(cache.error).toBeUndefined();
    expect(cache.want("a", "path")).toBe("failed");
    expect(cache.error).toBe("broken");
  });

  it("forgets everything when the device is lost, without freeing", () => {
    const { cache, freed, build } = make();
    build("a", "preview").done();
    cache.activate();
    const late = build("a", "path");
    cache.clear();
    late.done();
    expect(cache.live).toBeUndefined();
    expect(cache.want("a", "preview")).toBe("missing");
    expect(cache.want("a", "path")).toBe("missing");
    expect(freed).toEqual([]);
  });
});
