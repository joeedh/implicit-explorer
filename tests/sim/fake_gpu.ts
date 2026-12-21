/**
 * A GPUDevice that runs nothing, for testing the renderer without a GPU. It advances a fake
 * clock by what each dispatch should cost, and checks what the renderer asks for: buffer
 * ranges, destroyed buffers, pipelines against their uniforms, tiles used twice, and which
 * samples end up in which pixel. Problems go to S.errors.
 *
 * Importing it replaces the global timers, so each test file that does gets its own worker.
 */
export const S: any = { clock: 0, gpuFree: 0, timers: [] as any[], rafs: [] as any[], errors: new Map<string, number>(), log: [] as any[], shadows: true };
const g: any = globalThis;
g.window = { addEventListener() {}, _appstate: undefined };
Object.defineProperty(g, "performance", { value: { now: () => S.clock }, configurable: true });
g.requestAnimationFrame = (f: any) => S.rafs.push(f);
g.GPUBufferUsage = { UNIFORM: 1, COPY_DST: 2, STORAGE: 4, COPY_SRC: 8, MAP_READ: 16, QUERY_RESOLVE: 32 };
g.GPUMapMode = { READ: 1 };
g.GPUShaderStage = { COMPUTE: 1, FRAGMENT: 2 };
g.setTimeout = (f: any, ms: number) => S.timers.push({ t: S.clock + ms, f });
export const err = (m: string) => {
  S.errors.set(m, (S.errors.get(m) ?? 0) + 1);
};
S.cost = (kind: string) => ({ msPerMpx: kind === "path" ? 100 : 10, iters: kind === "path" ? 300 : 60 });
S.buildMs = () => 300;
S.buildFails = () => false;
const at = (t: number) => new Promise<void>((r) => S.timers.push({ t, f: r }));
export const flush = () => new Promise<void>((r) => setImmediate(r));

/** Stands in for getGpu's result. */
export function makeGpu() {
  let lose: any;
  const ids = new Map<string, number>();
  const names = new Map<number, string>();
  const idOf = (s: string) => {
    if (!ids.has(s)) {
      ids.set(s, ids.size + 1);
      names.set(ids.size, s);
    }
    return ids.get(s)!;
  };
  let lastDone = 0;
  const use = (b: any, what: string) => {
    if (b.destroyed) {
      err(`use of destroyed buffer ${b.label} in ${what}`);
    }
  };
  const dev: any = {
    features: new Set(["timestamp-query"]),
    dead: false,
    lost: new Promise((r) => (lose = r)),
    lose() {
      dev.dead = true;
      lose({ reason: "unknown", message: "sim" });
    },
    createBuffer(d: any) {
      if (!(d.size > 0)) err(`zero size buffer ${d.label}`);
      const b: any = { ...d, destroyed: false, destroy() { b.destroyed = true; } };
      if (d.label === "accum") {
        b.content = new Int32Array(d.size / 16);
        b.count = new Int32Array(d.size / 16);
      }
      if (d.label === "tile epochs") b.ep = new Uint32Array(d.size / 4);
      if (d.label === "guides") b.n = d.size / 32;
      b.mapAsync = async () => {
        await at(b.readyAt ?? S.clock);
        if (dev.dead || b.destroyed) throw new Error("lost");
      };
      b.getMappedRange = () => {
        const o = new ArrayBuffer(32);
        new BigUint64Array(o, 0, 2).set(b.ts);
        new Uint32Array(o, 16, 1)[0] = b.iters;
        return o;
      };
      b.unmap = () => {};
      return b;
    },
    createQuerySet: () => ({ destroy() {} }),
    createBindGroupLayout: (d: any) => d,
    createPipelineLayout: (d: any) => d,
    createShaderModule: (d: any) => ({
      ...d,
      getCompilationInfo: async () => ({ messages: S.buildFails(...(d.label.split(" ") as [string, string])) ? [{ type: "error", lineNum: 1, message: "x" }] : [] }),
    }),
    createRenderPipeline: (d: any) => d,
    async createComputePipelineAsync(d: any) {
      if (d.label.startsWith("denoise")) return { denoise: true };
      const [kind, hash] = d.label.split(" ");
      await at(S.clock + S.buildMs(kind, hash));
      return { kind, hash, dev };
    },
    createBindGroup: (d: any) => {
      for (const e of d.entries) use(e.resource.buffer, "createBindGroup");
      return d;
    },
    pushErrorScope() {},
    popErrorScope: async () => null,
    createCommandEncoder() {
      const cmds: any[] = [];
      return {
        clearBuffer() {},
        resolveQuerySet() {},
        copyBufferToBuffer(src: any, _o: number, dst: any) {
          cmds.push({ t: "copy", src, dst });
        },
        beginComputePass() {
          const c: any = { t: "compute", g: [] };
          cmds.push(c);
          return {
            setPipeline(p: any) {
              c.p = p;
              if (!p) err("setPipeline(undefined)");
            },
            setBindGroup(i: number, b: any) { c.g[i] = b; },
            dispatchWorkgroups(...n: number[]) { c.n = n; },
            end() {},
          };
        },
        beginRenderPass() {
          const c: any = { t: "render" };
          cmds.push(c);
          return { setPipeline() {}, setBindGroup(_i: number, b: any) { c.b = b; }, draw() {}, end() {} };
        },
        finish: () => cmds,
      };
    },
    queue: {
      writeBuffer(b: any, off: number, data: any, o2 = 0, n?: number) {
        use(b, "writeBuffer");
        const u8 = data instanceof ArrayBuffer ? new Uint8Array(data) : n !== undefined ? new Uint8Array(data.buffer, o2 * 4, n * 4) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        if (off + u8.length > b.size) err(`writeBuffer overflow ${b.label}`);
        b.data = u8.slice().buffer;
      },
      submit(list: any[]) {
        let ms = list.length ? 0.4 : 0;
        let view: any = {};
        const slots = new Set<any>();
        for (const cmds of list) {
          for (const c of cmds) {
            if (c.t === "compute") {
              if (!c.p || c.p.denoise) {
                ms += 2;
                S.log.push({ t: S.clock, kind: "denoise", ms: 2, px: 0 });
                continue;
              }
              view = {};
              ms += trace(c, view);
            } else if (c.t === "copy") {
              if (c.dst.label === "readback") {
                c.dst.ts = view.ts;
                c.dst.iters = view.iters;
                slots.add(c.dst);
              }
            } else {
              display(c);
            }
          }
        }
        const start = Math.max(S.clock, S.gpuFree);
        S.gpuFree = start + ms;
        lastDone = S.gpuFree + 1;
        for (const s of slots) s.readyAt = lastDone;
      },
      onSubmittedWorkDone: () => {
        S.onWait?.(dev);
        return at(Math.max(lastDone, S.clock));
      },
    },
  };

  function trace(c: any, view: any) {
    const bufs = c.g[1].entries.map((e: any) => e.resource.buffer);
    const [frameB, accum, tilesB, , epochs, guides] = bufs;
    for (const b of bufs) use(b, "trace");
    const params = c.g[0].entries[0].resource.buffer;
    use(params, "trace params");
    if (c.p.dev !== dev) err("pipeline of another device");
    const u = new Uint32Array(frameB.data);
    const f = new Float32Array(frameB.data);
    const [base, w, h] = u.slice(28, 31);
    const seed = u[40];
    const isPath = u[36] > 0;
    if (isPath !== (c.p.kind === "path")) err(`pipeline ${c.p.kind} run with ${isPath ? "path" : "preview"} uniforms`);
    if (f[34] > 0 && guides.label !== "guides") err("guides written with the placeholder bound");
    if (f[34] > 0 && guides.n < w * h) err("guides too small");
    const param = new Float32Array(params.data)[0];
    const id = idOf(`${c.p.kind}:${c.p.hash}:${param}:${Array.from(u.slice(0, 41)).join()}`);
    const tiles = new Uint32Array(tilesB.data);
    const tile = c.n[0] * 8;
    const n = c.n[2];
    if (n > 65535) err("too many workgroups");
    let px = 0;
    const slots = new Set();
    for (let k = 0; k < n; k++) {
      const [tx, ty, round, slot] = tiles.slice(k * 4, k * 4 + 4);
      if (slots.has(slot)) err("tile twice in a dispatch");
      slots.add(slot);
      if (slot >= epochs.ep.length) err(`epoch slot out of range (${c.p.kind}, base ${base})`);
      epochs.ep[slot] = seed;
      const x1 = Math.min(w, tx + tile);
      const y1 = Math.min(h, ty + tile);
      px += Math.max(0, x1 - tx) * Math.max(0, y1 - ty);
      if (base + (y1 - 1) * w + x1 > accum.content.length) err(`accum out of range (${c.p.kind}, base ${base}, ${w}x${h}, len ${accum.content.length})`);
      if (!S.shadows) continue;
      for (let y = ty; y < y1; y++) {
        for (let x = tx; x < x1; x++) {
          const i = base + y * w + x;
          if (round === 0) {
            accum.content[i] = id;
            accum.count[i] = 1;
          } else {
            if (accum.content[i] !== id) err(`samples mixed: ${base > 0 ? "low" : "full"} ${diff(names.get(accum.content[i]) ?? "", names.get(id)!)}`);
            if (accum.count[i] !== round) err("sample count != round");
            accum.count[i]++;
          }
        }
      }
    }
    const k = S.cost(c.p.kind, c.p.hash);
    const ms = (k.fixedMs ?? 0) + (k.msPerMpx * px) / 1e6 + (S.exact ? 0 : 0.02);
    view.ts = [0n, S.exact ? BigInt(Math.round(ms * 1e6)) : BigInt(Math.round(ms * 10)) * 100000n];
    view.iters = Math.round(k.iters * px);
    S.log.push({ t: S.clock, kind: c.p.kind, hash: c.p.hash, stage: base > 0 ? "low" : "full", ms, px, n, tile, w, h });
    return ms;
  }

  function display(c: any) {
    const [db, accum, epochs, den] = c.b.entries.map((e: any) => e.resource.buffer);
    for (const e of c.b.entries) use(e.resource.buffer, "display");
    const u = new Uint32Array(db.data);
    const [fb, fw, fh] = u;
    const [lb, lw, lh, scale] = u.slice(4);
    const [ftw, ltw, lbase, seed] = u.slice(8);
    const ftile = u[17];
    const ltile = u[19] || u[17];
    if (u[18] && (den.label !== "denoised" || den.size < fw * fh * 8)) err("denoised flag with the wrong buffer");
    // the canvas pixels per traced pixel, which the canvas covers whole
    const px = new Float32Array(db.data)[13];
    if (px !== 1 && px !== 2) err("display pixel scale " + px);
    let full = 0, low = 0, bg = 0;
    const step = S.shadows ? 1 : 4;
    const seen = new Set<number>();
    const freshAt = (cx: number, cy: number): boolean => {
      const x = Math.max(0, Math.min(fw - 1, cx));
      const y = Math.max(0, Math.min(fh - 1, cy));
      const es = Math.floor(y / ftile) * ftw + Math.floor(x / ftile);
      if (es >= lbase) err("full epoch slot overlaps low");
      if (fb + y * fw + x >= accum.content.length) err("display full accum range");
      if (epochs.ep[es] !== seed || (S.shadows && accum.count[fb + y * fw + x] === 0)) return false;
      if (S.shadows) seen.add(accum.content[fb + y * fw + x]);
      return true;
    };
    for (let y = 0; y < fh * px; y += step) {
      for (let x = 0; x < fw * px; x += step) {
        let any = false;
        if (px === 1) {
          any = freshAt(x, y);
        } else {
          const gx = (x + 0.5) / px - 0.5;
          const gy = (y + 0.5) / px - 0.5;
          for (let k = 0; k < 4; k++) {
            const wt = ((k & 1) ? gx - Math.floor(gx) : 1 - (gx - Math.floor(gx))) * ((k >> 1) ? gy - Math.floor(gy) : 1 - (gy - Math.floor(gy)));
            if (freshAt(Math.floor(gx) + (k & 1), Math.floor(gy) + (k >> 1)) && wt > 1e-6) any = true;
          }
        }
        if (any) {
          full++;
          continue;
        }
        let have = false;
        if (lw > 0) {
          const fx = (x + 0.5) / (scale * px) - 0.5;
          const fy = (y + 0.5) / (scale * px) - 0.5;
          for (let k = 0; k < 4; k++) {
            const ox = k & 1;
            const oy = k >> 1;
            const rx = fx - Math.floor(fx);
            const ry = fy - Math.floor(fy);
            const wt = (ox ? rx : 1 - rx) * (oy ? ry : 1 - ry);
            const cx = Math.max(0, Math.min(lw - 1, Math.floor(fx) + ox));
            const cy = Math.max(0, Math.min(lh - 1, Math.floor(fy) + oy));
            const slot = lbase + Math.floor(cy / ltile) * ltw + Math.floor(cx / ltile);
            if (slot >= epochs.ep.length) err("display low slot range");
            if (lb + cy * lw + cx >= accum.content.length) err("display low accum range");
            if (epochs.ep[slot] === seed && wt > 1e-6) {
              have = true;
              if (S.shadows) seen.add(accum.content[lb + cy * lw + cx]);
            }
          }
        }
        if (have) low++;
        else bg++;
      }
    }
    for (const i of seen) {
      const s = names.get(i);
      if (s === undefined) {
        err("display reads unwritten pixel as fresh");
        continue;
      }
      const sd = Number(s.split(":")[3].split(",")[40]);
      if (sd !== seed) err("display shows a stale seed as fresh");
    }
    const tot = full + low + bg || 1;
    S.disp = { full: full / tot, low: low / tot, bg: bg / tot, scale, den: u[18], lw, t: S.clock };
    S.log.push({ kind: "display", seed, ...S.disp });
  }
  S.device = dev;
  return { device: dev, format: "bgra8unorm", info: {} };
}

export const rsDefault = () => ({
  mode: 1, previewSamples: 32, targetSamples: 256, maxBounces: 4, clampIndirect: 0, useBlue: false, blueMethod: 1, resolution: 0, denoise: true, exposure: 0, tonemap: 0,
  sunDirection: [0.45, 0.8, 0.35], sunColor: [1, 1, 1], sunStrength: 3, sunAngle: 1, skyColor: [1, 1, 1], skyStrength: 1, aoStrength: 1, debugView: 0,
});
export function makeHost(w: number, h: number) {
  const cam: any = { fov: 40, yaw: 0, basis() { return { eye: [cam.yaw, 0, 6], right: [1, 0, 0], up: [0, 1, 0], forward: [0, 0, -1] }; } };
  const ctx = { configure() {}, unconfigure() {}, getCurrentTexture: () => ({ createView: () => ({}) }) };
  return { camera: cam, canvas: { width: w, height: h, getContext: () => ctx } } as any;
}
export async function runTo(t: number) {
  for (;;) {
    S.timers.sort((a: any, b: any) => a.t - b.t);
    if (S.timers.length && S.timers[0].t <= t) {
      const x = S.timers.shift();
      S.clock = Math.max(S.clock, x.t);
      x.f();
      await flush();
      continue;
    }
    break;
  }
  S.clock = t;
}
export async function frame(dt = 16.7) {
  await flush();
  await runTo(S.clock + dt);
  await flush();
  const r = S.rafs;
  S.rafs = [];
  for (const f of r) f(S.clock);
  await flush();
  return r.length;
}
function diff(a: string, b: string): string {
  const x = a.split(/[:,]/);
  const y = b.split(/[:,]/);
  const out: string[] = [];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] !== y[i]) out.push(i < 3 ? `${["kind", "hash", "param"][i]} ${x[i]} -> ${y[i]}` : `word ${i - 3}`);
  }
  return out.join("; ");
}

/** Stands in for compileDocument. */
export function compileDocument(doc: any) {
  return { hash: doc.hash, wgsl: `// ${doc.hash}\n`, paramCount: 1, messages: [], lineNodes: [], expandedSize: 1, materialSize: 1, doc };
}

/** Stands in for writeParams. */
export function writeParams(scene: any, buf: Float32Array) {
  buf[0] = scene.doc.param;
}

/** Forgets what earlier runs scheduled. */
export function restart() {
  S.log = [];
  S.timers = [];
  S.rafs = [];
  S.gpuFree = S.clock;
  S.disp = undefined;
  S.onWait = undefined;
  S.errors.clear();
}
