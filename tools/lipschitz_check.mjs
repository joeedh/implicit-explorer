#!/usr/bin/env node
/**
 * Checks on the GPU that each node's distance stays 1-Lipschitz, which makes it a lower
 * bound on the true distance and so safe to sphere-trace. Runs while the app is up.
 *
 *   node tools/lipschitz_check.mjs [--port N | --profile DIR] [file.wgsl ...]
 *
 * With no files it checks tests/golden/lip/, which tests/nodes.test.ts writes: one small
 * scene per node, with a header holding the sample box, the allowed limit and the params.
 * Each scene evaluates sdf_root at 256k short random point pairs inside the box and
 * reports the largest |d(a) - d(b)| / |a - b|. Exits 1 if any scene exceeds its limit.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connectApp } from "./cdp.mjs";
import { loadKernels } from "./kernels_bundle.mjs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const args = process.argv.slice(2);
const cdpArgs = [];
for (const flag of ["--port", "--profile"]) {
  const i = args.indexOf(flag);
  if (i >= 0) {
    cdpArgs.push(...args.splice(i, 2));
  }
}

const lipDir = path.join(repoRoot, "tests", "golden", "lip");
const files = args.length > 0 ? args : fs.readdirSync(lipDir).filter((f) => f.endsWith(".wgsl")).map((f) => path.join(lipDir, f));

const preludeSrc = fs.readFileSync(path.join(repoRoot, "src", "graph", "codegen", "prelude.ts"), "utf8");
const paramsDecl = /PARAMS_DECL = "([^"]+)"/.exec(preludeSrc)[1];
// The wavelet noise's tile, at group 0, binding 8, as the renderer binds it.
const K = await loadKernels();
const waveletDecl = K.WAVELET_DECL;

/** Pair separation; short, so the ratio is close to the local gradient. */
const DELTA = 0.02;
const GROUPS = 4096;
const SIZE = 64;

const kernel = `
@group(0) @binding(1) var<storage, read_write> lip_out: array<vec4f>;
@group(0) @binding(2) var<uniform> lip_box: vec4f;

fn lip_hash(x: u32) -> u32 {
  var h = x * 747796405u + 2891336453u;
  h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
  return (h >> 22u) ^ h;
}

fn lip_rand(s: ptr<function, u32>) -> f32 {
  *s = lip_hash(*s);
  return f32(*s) / 4294967296.0;
}

@compute @workgroup_size(${SIZE}) fn lip_main(@builtin(global_invocation_id) gid: vec3u) {
  // keeps the tile in the auto layout, so the bind group can always hold it
  _ = wavelet_tile[0];
  var s = gid.x * 9781u + 1u;
  let a = (vec3f(lip_rand(&s), lip_rand(&s), lip_rand(&s)) * 2.0 - 1.0) * lip_box.x;
  let z = lip_rand(&s) * 2.0 - 1.0;
  let phi = lip_rand(&s) * 6.2831853;
  let dir = vec3f(sqrt(1.0 - z * z) * cos(phi), z, sqrt(1.0 - z * z) * sin(phi));
  let b = a + dir * ${DELTA};
  let da = sdf_root(a).d;
  let db = sdf_root(b).d;
  lip_out[gid.x] = vec4f(abs(da - db) / ${DELTA}, a);
}`;

const scenes = files.map((f) => {
  const text = fs.readFileSync(f, "utf8");
  const header = /^\/\/ lip: (.*)$/m.exec(text);
  if (header === null) {
    throw new Error(`${f} has no "// lip:" header`);
  }
  const meta = JSON.parse(header[1]);
  return { name: path.basename(f, ".wgsl"), code: `${paramsDecl}\n${waveletDecl}\n${text}${kernel}`, ...meta };
});

const probe = `(async (scenes, wavelet) => {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const n = ${GROUPS * SIZE};
  const out = [];
  try {
    const tile = device.createBuffer({ size: wavelet.length * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(tile, 0, new Float32Array(wavelet));
    for (const sc of scenes) {
      const mod = device.createShaderModule({ code: sc.code });
      const info = await mod.getCompilationInfo();
      const errs = info.messages.filter((m) => m.type === "error").map((m) => m.lineNum + ": " + m.message);
      if (errs.length > 0) {
        out.push({ name: sc.name, errors: errs });
        continue;
      }
      const pipe = await device.createComputePipelineAsync({ layout: "auto", compute: { module: mod, entryPoint: "lip_main" } });
      const params = device.createBuffer({ size: Math.max(16, sc.params.length * 4), usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(params, 0, new Float32Array(sc.params));
      const box = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(box, 0, new Float32Array([sc.box, 0, 0, 0]));
      const res = device.createBuffer({ size: n * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const read = device.createBuffer({ size: n * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const bg = device.createBindGroup({
        layout: pipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: params } },
          { binding: 1, resource: { buffer: res } },
          { binding: 2, resource: { buffer: box } },
          { binding: 8, resource: { buffer: tile } },
        ],
      });
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(pipe);
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(${GROUPS});
      pass.end();
      enc.copyBufferToBuffer(res, 0, read, 0, n * 16);
      device.queue.submit([enc.finish()]);
      await read.mapAsync(GPUMapMode.READ);
      const v = new Float32Array(read.getMappedRange());
      let max = 0, at = [0, 0, 0], nonFinite = 0;
      for (let i = 0; i < n; i++) {
        const r = v[i * 4];
        if (!Number.isFinite(r)) {
          nonFinite++;
        } else if (r > max) {
          max = r;
          at = [v[i * 4 + 1], v[i * 4 + 2], v[i * 4 + 3]];
        }
      }
      read.unmap();
      for (const b of [params, box, res, read]) b.destroy();
      out.push({ name: sc.name, limit: sc.limit, max, at, nonFinite });
    }
  } finally {
    device.destroy();
  }
  return out;
})(${JSON.stringify(scenes)}, ${JSON.stringify(Array.from(K.waveletTile()))})`;

const cdp = await connectApp(cdpArgs);
try {
  const res = await cdp.send("Runtime.evaluate", { expression: probe, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
  }
  let failed = false;
  for (const r of res.result.value) {
    if (r.errors) {
      failed = true;
      console.log(`FAIL ${r.name}: compile errors`);
      for (const e of r.errors) {
        console.log(`     ${e}`);
      }
      continue;
    }
    const ok = r.max <= r.limit * (1 + 1e-3) && r.nonFinite === 0;
    failed ||= !ok;
    const where = r.at.map((x) => x.toFixed(3)).join(", ");
    const nf = r.nonFinite > 0 ? `, ${r.nonFinite} non-finite` : "";
    console.log(`${ok ? "ok  " : "FAIL"} ${r.name.padEnd(18)} max ${r.max.toFixed(4)} (limit ${r.limit}) at (${where})${nf}`);
  }
  process.exitCode = failed ? 1 : 0;
} finally {
  cdp.close();
}
