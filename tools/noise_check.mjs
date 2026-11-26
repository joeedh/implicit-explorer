#!/usr/bin/env node
/**
 * Checks the Noise node's functions on the GPU. Runs while the app is up.
 *
 *   node tools/noise_check.mjs [--port N | --profile DIR]
 *
 * It tests the code in tests/golden/wgsl/shader_nodes.wgsl, and looks at the value before the
 * node's clamp to 0..1, because a clamp can hide a NaN. For each kind it checks:
 *   - the mean, and that few samples fall outside 0..1
 *   - continuity across the first octave's lattice planes, on both sides of zero
 *   - a finite result for out-of-range and infinite inputs
 * Exits 1 if any check fails.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connectApp } from "./cdp.mjs";
import { loadKernels } from "./kernels_bundle.mjs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (...p) => fs.readFileSync(path.join(repoRoot, ...p), "utf8");
const paramsDecl = /PARAMS_DECL = "([^"]+)"/.exec(read("src", "graph", "codegen", "prelude.ts"))[1].replace("@group(0)", "@group(1)");
// The wavelet tile moves to group 1 with the params, still at binding 8.
const K = await loadKernels();
const waveletDecl = K.WAVELET_DECL.replace("@group(0)", "@group(1)");
const scene = read("tests", "golden", "wgsl", "shader_nodes.wgsl");

/** The first octave's offset, which places its lattice planes; must match noise_wgsl.ts. */
const OFFSET = [17.137, 31.711, 47.293];
for (const v of OFFSET) {
  if (!scene.includes(String(v))) {
    throw new Error(`The noise offset changed: ${v} isn't in the golden`);
  }
}

// Each item is two vec4f: the point, then detail, roughness and lacunarity.
const module = (kind) => `${paramsDecl}
${waveletDecl}
${scene}
@group(0) @binding(0) var<storage, read> items: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> results: array<f32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  // keeps the tile in the auto layout, so group 1 can always hold it
  _ = wavelet_tile[0];
  if (id.x >= arrayLength(&results)) { return; }
  let p = items[id.x * 2u];
  let a = items[id.x * 2u + 1u];
  results[id.x] = noise_${kind}(p.xyz, a.x, a.y, a.z);
}`;

const N = 65536;
let seed = 12345;
function rnd() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}
const point = (r) => [0, 1, 2].map(() => (rnd() * 2 - 1) * r);

const cases = [];
for (const detail of [1, 2, 8]) {
  cases.push({ name: `distribution, detail ${detail}`, items: Array.from({ length: N }, () => [...point(50), detail, 0.5, 2]) });
}

/** Points just either side of a lattice plane, as consecutive pairs. */
const DELTA = 1e-3;
const pairs = [];
for (let i = 0; i < N / 2; i++) {
  const p = point(8);
  const axis = i % 3;
  const plane = Math.round(rnd() * 100 - 50) - OFFSET[axis];
  for (const side of [-0.5, 0.5]) {
    const q = [...p];
    q[axis] = plane + side * DELTA;
    pairs.push([...q, 1, 0.5, 2]);
  }
}
cases.push({ name: "continuity", items: pairs });

const bad = [];
const P = [0.3, 0.7, -1.1];
for (const x of [1e9, -1e9, 1e30, -1e30, 3e38, Infinity, -Infinity]) {
  bad.push([x, x, x, 8, 0.5, 2], [x, 0.3, 0.2, 2, 0.5, 8], [x, -x, 1, 8, 1, 100]);
}
for (const d of [-3, 0, 0.5, 100, 1e30, Infinity]) {
  bad.push([...P, d, 0.5, 2]);
}
for (const r of [-1, -0.99, 0, 1, 2, 1e10, Infinity, -Infinity]) {
  bad.push([...P, 2, r, 2], [...P, 8, r, 2]);
}
for (const l of [-5, 0, 1, 1e6, 1e30, Infinity, -Infinity]) {
  bad.push([...P, 8, 0.5, l], [1e30, 1, 1, 8, 0.5, l]);
}
cases.push({ name: "out-of-range inputs", items: bad });

const probe = `(async (modules, cases, wavelet) => {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const out = [];
  try {
    const tile = device.createBuffer({ size: wavelet.length * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(tile, 0, new Float32Array(wavelet));
    for (const [kind, code] of modules) {
      const mod = device.createShaderModule({ code });
      const errs = (await mod.getCompilationInfo()).messages.filter((m) => m.type === "error").map((m) => m.lineNum + ": " + m.message);
      if (errs.length > 0) { throw new Error(errs.join("\\n")); }
      const pipe = await device.createComputePipelineAsync({ layout: "auto", compute: { module: mod, entryPoint: "main" } });
      const tileGroup = device.createBindGroup({ layout: pipe.getBindGroupLayout(1), entries: [{ binding: 8, resource: { buffer: tile } }] });
      for (const c of cases) {
        // JSON has no infinities, so they come as strings
        const data = new Float32Array(c.items.length * 8);
        c.items.forEach((it, i) => data.set([+it[0], +it[1], +it[2], 0, +it[3], +it[4], +it[5], 0], i * 8));
        const items = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
        device.queue.writeBuffer(items, 0, data);
        const size = c.items.length * 4;
        const res = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
        const back = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: items } }, { binding: 1, resource: { buffer: res } }] });
        const enc = device.createCommandEncoder();
        const pass = enc.beginComputePass();
        pass.setPipeline(pipe);
        pass.setBindGroup(0, bg);
        pass.setBindGroup(1, tileGroup);
        pass.dispatchWorkgroups(Math.ceil(c.items.length / 64));
        pass.end();
        enc.copyBufferToBuffer(res, 0, back, 0, size);
        device.queue.submit([enc.finish()]);
        await back.mapAsync(GPUMapMode.READ);
        const v = new Float32Array(back.getMappedRange());
        const r = { kind, name: c.name, n: v.length, nonFinite: [], outside: 0, sum: 0, sq: 0, min: Infinity, max: -Infinity, jump: 0 };
        for (let i = 0; i < v.length; i++) {
          if (!Number.isFinite(v[i])) { r.nonFinite.push(i); continue; }
          r.outside += v[i] < 0 || v[i] > 1 ? 1 : 0;
          r.sum += v[i];
          r.sq += v[i] * v[i];
          r.min = Math.min(r.min, v[i]);
          r.max = Math.max(r.max, v[i]);
          if (i % 2 === 1) { r.jump = Math.max(r.jump, Math.abs(v[i] - v[i - 1])); }
        }
        out.push(r);
      }
    }
  } finally {
    device.destroy();
  }
  return out;
})`;

const jsonCases = cases.map((c) => ({ ...c, items: c.items.map((it) => it.map((x) => (Number.isFinite(x) ? x : String(x)))) }));
const modules = ["gradient", "value"].map((k) => [k, module(k)]);
const cdp = await connectApp(process.argv.slice(2));
let results;
try {
  const r = await cdp.send("Runtime.evaluate", {
    expression: `${probe}(${JSON.stringify(modules)}, ${JSON.stringify(jsonCases)}, ${JSON.stringify(Array.from(K.waveletTile()))})`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  }
  results = r.result.value;
} finally {
  cdp.close();
}

let failed = false;
for (const r of results) {
  const mean = r.sum / r.n;
  const std = Math.sqrt(Math.max(0, r.sq / r.n - mean * mean));
  const problems = [];
  if (r.nonFinite.length > 0) {
    const items = cases.find((c) => c.name === r.name).items;
    problems.push(`${r.nonFinite.length} not finite, e.g. ${JSON.stringify(items[r.nonFinite[0]].map(String))}`);
  }
  if (r.name.startsWith("distribution")) {
    if (Math.abs(mean - 0.5) > 0.03) {
      problems.push("mean isn't near 0.5");
    }
    if (r.outside / r.n > 0.01) {
      problems.push("more than 1% outside 0..1");
    }
  }
  // the steepest slope is about one unit per unit of distance, so a jump this size is a seam
  if (r.name === "continuity" && r.jump > 5 * DELTA) {
    problems.push(`jumps by ${r.jump.toFixed(4)} across a lattice plane`);
  }
  failed ||= problems.length > 0;
  const stats = `mean ${mean.toFixed(3)} std ${std.toFixed(3)} range ${r.min.toFixed(3)}..${r.max.toFixed(3)} outside ${((100 * r.outside) / r.n).toFixed(2)}%`;
  const jump = r.name === "continuity" ? ` jump ${r.jump.toFixed(5)}` : "";
  console.log(`${problems.length > 0 ? "FAIL" : "ok  "} ${r.kind}: ${r.name}: ${stats}${jump}${problems.length > 0 ? ` (${problems.join("; ")})` : ""}`);
}
process.exit(failed ? 1 : 0);
