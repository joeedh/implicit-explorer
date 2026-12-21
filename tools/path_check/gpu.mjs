/**
 * Runs the renderer's kernels in the app over CDP, and reads the images back. Work goes out
 * in submits of well under 150 ms, one at a time.
 */
import { connectApp } from "../cdp.mjs";
import { loadKernels } from "../kernels_bundle.mjs";

export const K = await loadKernels();

const DEG = Math.PI / 180;

/** An orbit camera in the shape FrameUniforms takes; see src/render/camera.ts. */
function camera(c) {
  const cy = Math.cos(c.yaw * DEG);
  const sy = Math.sin(c.yaw * DEG);
  const cp = Math.cos(c.pitch * DEG);
  const sp = Math.sin(c.pitch * DEG);
  const off = [cp * sy, sp, cp * cy];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const forward = off.map((x) => -x);
  let right = cross(forward, [0, 1, 0]);
  const l = Math.hypot(...right);
  right = right.map((x) => x / l);
  const eye = off.map((x, i) => x * c.distance + c.target[i]);
  return { fov: c.fov, basis: () => ({ eye, right, up: cross(right, forward), forward }) };
}

const SETTINGS = {
  sunDirection: [0.45, 0.8, 0.35],
  sunColor: [1, 0.95, 0.88],
  sunStrength: 3,
  sunAngle: 1,
  skyColor: [0.45, 0.6, 0.85],
  skyStrength: 1,
  aoStrength: 1,
  debugView: 0,
  maxBounces: 4,
  clampIndirect: 0,
};
const CAMERA = { yaw: -40, pitch: 15, distance: 6, fov: 40, target: [0, 0, 0] };

/**
 * A job for run(). Options:
 *   scene: WGSL; params: its vec4f params; kind: "path" or "preview"
 *   patch: edits the kernel's text; sky: a WGSL expression that replaces the sky
 *   rs, cam: render settings and camera, over the defaults
 *   w, h, spp, seed; denoise: also run the denoiser; denoisePatch: edits its shader
 */
export function job(o) {
  const { scene, params = [0, 0, 0, 0], kind = "path", w = 64, h = 64, spp = 64, seed = 7 } = o;
  let kernel = kind === "path" ? K.PATH_KERNEL : K.PREVIEW_KERNEL;
  if (o.sky !== undefined) {
    kernel = edit(kernel, /fn sky_gradient\(rd: vec3f\) -> vec3f \{[^}]*\}/, `fn sky_gradient(rd: vec3f) -> vec3f { return ${o.sky}; }`);
  }
  if (o.patch !== undefined) {
    kernel = o.patch(kernel);
  }
  const f = new K.FrameUniforms();
  f.pack({ ...SETTINGS, ...o.rs }, kind, camera({ ...CAMERA, ...o.cam }), { base: 0, w, h }, seed, true, 0, scene.includes("const SUBSURFACE = true;"));
  return {
    code: K.TRACE_HEADER + scene + kernel,
    params: Array.from(params),
    frame: Array.from(new Uint32Array(f.data)),
    w,
    h,
    spp,
    denoise: o.denoise
      ? { code: o.denoisePatch ? o.denoisePatch(K.DENOISE_SHADER) : K.DENOISE_SHADER, steps: K.denoiseSteps(w, h), exposure: o.exposure ?? 0 }
      : undefined,
  };
}

/** Replaces text that must be there, so that a check can't silently stop checking. */
export function edit(text, from, to) {
  const out = text.replace(from, to);
  if (out === text) {
    throw new Error(`the kernel has no ${from}`);
  }
  return out;
}

/** Runs in the app's page. */
async function page(jobs, energy, guideBytes, energyBytes, wavelet, blue) {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const errors = [];
  device.addEventListener("uncapturederror", (e) => errors.push(e.error.message));
  const U = GPUBufferUsage;
  const buffer = (size, usage) => device.createBuffer({ size, usage });
  const layout = (types) => device.createBindGroupLayout({ entries: types.map((type, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })) });
  const group = (l, bs) => device.createBindGroup({ layout: l, entries: bs.map((b, binding) => ({ binding, resource: b.buffer ? b : { buffer: b } })) });
  // the params at 0 and the wavelet tile at 8, as in src/render/resources.ts
  const paramsLayout = device.createBindGroupLayout({
    entries: [0, 8].map((binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } })),
  });
  const viewLayout = layout(["uniform", "storage", "read-only-storage", "storage", "storage", "storage", "uniform", "uniform"]);
  const traceLayout = device.createPipelineLayout({ bindGroupLayouts: [paramsLayout, viewLayout] });
  const pipelines = new Map();
  const pipeline = async (code, entryPoint, l) => {
    const key = entryPoint + code;
    if (!pipelines.has(key)) {
      const module = device.createShaderModule({ code });
      const bad = (await module.getCompilationInfo()).messages.filter((m) => m.type === "error");
      if (bad.length > 0) {
        throw new Error(bad.map((m) => `${m.message} | ${code.split("\n")[m.lineNum - 1]}`).join("\n"));
      }
      pipelines.set(key, await device.createComputePipelineAsync({ layout: l, compute: { module, entryPoint } }));
    }
    return pipelines.get(key);
  };
  const energyBuf = buffer(energyBytes, U.UNIFORM | U.COPY_DST);
  device.queue.writeBuffer(energyBuf, 0, new Float32Array(energy));
  const blueBuf = buffer(blue.length * 4, U.UNIFORM | U.COPY_DST);
  device.queue.writeBuffer(blueBuf, 0, new Uint32Array(blue));
  const waveletBuf = buffer(wavelet.length * 4, U.STORAGE | U.COPY_DST);
  device.queue.writeBuffer(waveletBuf, 0, new Float32Array(wavelet));
  const SLOTS = 32;
  const TILE = 32;
  const base64 = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 32768) {
      s += String.fromCharCode(...bytes.subarray(i, i + 32768));
    }
    return btoa(s);
  };
  const out = [];
  for (const j of jobs) {
    const pixels = j.w * j.h;
    const params = buffer(Math.max(16, j.params.length * 4), U.STORAGE | U.COPY_DST);
    device.queue.writeBuffer(params, 0, new Float32Array(j.params));
    const frame = buffer(j.frame.length * 4, U.UNIFORM | U.COPY_DST);
    device.queue.writeBuffer(frame, 0, new Uint32Array(j.frame));
    const accum = buffer(pixels * 16, U.STORAGE | U.COPY_SRC);
    const guides = buffer(pixels * guideBytes, U.STORAGE | U.COPY_SRC);
    const tw = Math.ceil(j.w / TILE);
    const tiles = tw * Math.ceil(j.h / TILE);
    const stats = buffer(16, U.STORAGE | U.COPY_SRC);
    const epochs = buffer(tiles * 4, U.STORAGE);
    const stride = Math.ceil((tiles * 16) / 256) * 256;
    const tileBuf = buffer(stride * SLOTS, U.STORAGE | U.COPY_DST);
    const g0 = device.createBindGroup({
      layout: paramsLayout,
      entries: [
        { binding: 0, resource: { buffer: params } },
        { binding: 8, resource: { buffer: waveletBuf } },
      ],
    });
    const slots = [];
    for (let k = 0; k < SLOTS; k++) {
      slots.push(group(viewLayout, [frame, accum, { buffer: tileBuf, offset: k * stride, size: stride }, stats, epochs, guides, energyBuf, blueBuf]));
    }
    const p = await pipeline(j.code, "trace", traceLayout);
    let round = 0;
    let first = 0;
    let quota = 1;
    let total = 0;
    while (round < j.spp) {
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(p);
      pass.setBindGroup(0, g0);
      let left = quota;
      for (let k = 0; k < SLOTS && left > 0 && round < j.spp; k++) {
        const n = Math.min(left, tiles - first);
        const data = new Uint32Array(n * 4);
        for (let i = 0; i < n; i++) {
          const t = first + i;
          data.set([(t % tw) * TILE, Math.floor(t / tw) * TILE, round, t], i * 4);
        }
        device.queue.writeBuffer(tileBuf, k * stride, data);
        pass.setBindGroup(1, slots[k]);
        pass.dispatchWorkgroups(TILE / 8, TILE / 8, n);
        left -= n;
        first += n;
        if (first === tiles) {
          first = 0;
          round++;
        }
      }
      pass.end();
      const t0 = performance.now();
      device.queue.submit([enc.finish()]);
      await device.queue.onSubmittedWorkDone();
      const ms = performance.now() - t0;
      total += ms;
      if (ms < 25) {
        quota *= 2;
      } else if (ms > 60) {
        quota = Math.max(1, quota >> 1);
      }
      quota = Math.min(quota, tiles * SLOTS);
    }

    const r = { ms: total };
    const read = async (src, size) => {
      const b = buffer(size, U.MAP_READ | U.COPY_DST);
      const enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(src, 0, b, 0, size);
      device.queue.submit([enc.finish()]);
      await b.mapAsync(GPUMapMode.READ);
      const bytes = new Uint8Array(b.getMappedRange().slice(0));
      b.destroy();
      return bytes;
    };
    r.accum = base64(await read(accum, pixels * 16));
    r.iters = new Uint32Array((await read(stats, 16)).buffer)[0] / (pixels * j.spp);
    if (j.denoise) {
      const dl = layout(["uniform", "read-only-storage", "read-only-storage", "read-only-storage", "storage", "storage"]);
      const pl = device.createPipelineLayout({ bindGroupLayouts: [dl] });
      const names = { prepare: "prepare", filter: "filter_pass", finish: "finish" };
      const work = [buffer(pixels * 16, U.STORAGE), buffer(pixels * 16, U.STORAGE)];
      const result = buffer(pixels * 8, U.STORAGE | U.COPY_SRC);
      const uni = buffer(32, U.UNIFORM | U.COPY_DST);
      for (const s of j.denoise.steps) {
        const data = new ArrayBuffer(32);
        new Uint32Array(data).set([j.w, j.h, s.spacing, s.y0]);
        new Float32Array(data).set([16 * 2 ** -j.denoise.exposure], 4);
        device.queue.writeBuffer(uni, 0, data);
        const dp = await pipeline(j.denoise.code, names[s.stage], pl);
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(dp);
        pass.setBindGroup(0, group(dl, [uni, accum, guides, work[s.from], work[1 - s.from], result]));
        pass.dispatchWorkgroups(Math.ceil(j.w / 8), Math.ceil((s.y1 - s.y0) / 8));
        pass.end();
        device.queue.submit([enc.finish()]);
        await device.queue.onSubmittedWorkDone();
      }
      r.denoised = base64(await read(result, pixels * 8));
    }
    out.push(r);
    for (const b of [params, frame, accum, guides, stats, epochs, tileBuf]) {
      b.destroy();
    }
  }
  device.destroy();
  if (errors.length > 0) {
    throw new Error(errors.join("\n"));
  }
  return out;
}

const bytes = (s) => {
  const b = Buffer.from(s, "base64");
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
};

function half(h) {
  const e = (h >> 10) & 31;
  const m = h & 1023;
  const v = e === 0 ? m * 2 ** -24 : e === 31 ? (m ? NaN : Infinity) : (1 + m / 1024) * 2 ** (e - 15);
  return h & 0x8000 ? -v : v;
}

let cdp;

/** Runs jobs in order. Each result has the mean image (rgb), per-pixel sample counts, and more. */
export async function run(jobs, cdpArgs = []) {
  cdp ??= await connectApp(cdpArgs);
  const args = [jobs, Array.from(K.buildEnergyTable()), K.GUIDE_BYTES, K.ENERGY_BYTES, Array.from(K.waveletTile()), Array.from(K.blueNoiseWords())].map((x) => JSON.stringify(x)).join(", ");
  const r = await cdp.send("Runtime.evaluate", { expression: `(${page})(${args})`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  }
  return r.result.value.map((o, k) => {
    const a = new Float32Array(bytes(o.accum));
    const n = jobs[k].w * jobs[k].h;
    const rgb = new Float32Array(n * 3);
    const count = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      count[i] = a[i * 4 + 3];
      for (let c = 0; c < 3; c++) {
        rgb[i * 3 + c] = count[i] > 0 ? a[i * 4 + c] / count[i] : 0;
      }
    }
    let denoised;
    if (o.denoised !== undefined) {
      const h = new Uint16Array(bytes(o.denoised));
      denoised = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) {
        denoised.set([half(h[i * 4]), half(h[i * 4 + 1]), half(h[i * 4 + 2])], i * 3);
      }
    }
    return { ...o, accum: undefined, w: jobs[k].w, h: jobs[k].h, rgb, count, denoised };
  });
}

export function close() {
  cdp?.close();
}

export const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

/** Root mean square difference of two images, after x / (1 + x). */
export function error(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += (a[i] / (1 + a[i]) - b[i] / (1 + b[i])) ** 2;
  }
  return Math.sqrt(s / a.length);
}
