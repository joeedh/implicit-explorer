#!/usr/bin/env node
/**
 * Checks the dual-number helpers (src/graph/codegen/dual_prelude.ts) on the GPU, against
 * finite differences of their own values. Runs while the app is up.
 *
 *   node tools/dual_check.mjs [--port N | --profile DIR] [--verbose]
 *
 * Each argument of a helper is a linear function of P, c + J P, so its exact derivative is J.
 * For each helper and size it checks:
 *   - the derivative against central differences at two step sizes. Points where the two
 *     differ are near a kink or a jump, and are skipped.
 *   - at hazard inputs (0, ±1, tiny, huge), that a finite value never has a NaN or infinite
 *     derivative. A value that is itself infinite, like 1 / 0, is exempt; there the codegen's
 *     d_finite3 scrub takes over.
 * Exits 1 if any check fails.
 */
import { connectApp } from "./cdp.mjs";
import { loadKernels } from "./kernels_bundle.mjs";

const K = await loadKernels();
const verbose = process.argv.includes("--verbose");

/** [op, sizes to test, argument sizes given n, result size given n] */
const UNARY = ["neg", "sin", "cos", "tan", "atan", "abs", "sign", "floor", "ceil", "fract", "exp", "radians", "degrees", "asin", "acos", "sqrt", "log"];
const BINARY = ["add", "sub", "mul", "div", "divsafe", "atan2", "min", "max", "step", "pow", "mod"];
const TERNARY = ["clamp", "mix", "smoothstep"];
const ALL = [1, 2, 3, 4];
const OPS = [
  ...UNARY.map((op) => [op, ALL, (n) => [n], (n) => n]),
  ...BINARY.map((op) => [op, op === "divsafe" ? [1] : ALL, (n) => [n, n], (n) => n]),
  ...TERNARY.map((op) => [op, ALL, (n) => [n, n, n], (n) => n]),
  ["splat", [2, 3, 4], () => [1], (n) => n],
  ["length", ALL, (n) => [n], () => 1],
  ["distance", ALL, (n) => [n, n], () => 1],
  ["dot", [2, 3, 4], (n) => [n, n], () => 1],
  ["cross", [3], () => [3, 3], () => 3],
  ["normalize", [2, 3, 4], (n) => [n], (n) => n],
  ["select", ALL, (n) => [n, n], (n) => n],
  ["selectv", [2, 3, 4], (n) => [n, n], (n) => n],
];

const vec = (s) => (s === 1 ? "f32" : `vec${s}f`);
const read = (base, s) => (s === 1 ? `items[${base}]` : `vec${s}f(${Array.from({ length: s }, (_, i) => `items[${base} + ${i}u]`).join(", ")})`);
const comp = (x, s, j) => (s === 1 ? x : `${x}[${j}]`);

/** Floats per item: P, then each argument's c and J. */
const stride = (args) => 3 + args.reduce((t, s) => t + 4 * s, 0);
/** Floats per result: the value, the derivative, then f(P + h e_k) and f(P - h e_k) for each step. */
const rstride = (r) => 4 * r + 12 * r;
const H = [1e-2, 1e-3];

/**
 * Helpers whose true derivative is beyond f32 at a hazard input, such as 1 / x at x = 1e-30.
 * The hazard check skips them; the codegen's d_finite3 scrub turns those derivatives into 0.
 */
const UNBOUNDED = new Set(["div", "divsafe", "pow"]);

/** Keeps mod's divisor away from 0, where jumps are so dense that differences average them out. */
const AWAY_FROM_ZERO = { mod: [1] };

function moduleFor(op, n) {
  const helpers = new Map();
  const dual = new K.DualWgsl((name, wgsl) => helpers.set(name, wgsl));
  const entry = OPS.find((o) => o[0] === op);
  const args = entry[2](n);
  const r = entry[3](n);
  const fn = dual.fn(op, n);
  for (const s of [...args, r]) {
    dual.struct(s);
  }

  let off = 3;
  const argFns = args.map((s, i) => {
    const c = off;
    const j = off + s;
    off += 4 * s;
    return `fn arg${i}(b: u32, P: vec3f) -> D${s} {
  let c = ${read(`b + ${c}u`, s)};
  let j0 = ${read(`b + ${j}u`, s)};
  let j1 = ${read(`b + ${j + s}u`, s)};
  let j2 = ${read(`b + ${j + 2 * s}u`, s)};
  return D${s}(c + j0 * P.x + j1 * P.y + j2 * P.z, ${s === 1 ? "vec3f" : `mat3x${s}f`}(j0, j1, j2));
}`;
  });
  const call = args.map((_, i) => `arg${i}(b, P)`);
  if (op === "select") {
    call.push("arg0(b, P).v" + (n === 1 ? "" : ".x") + " > 0.0");
  } else if (op === "selectv") {
    call.push(`arg0(b, P).v > vec${n}f(0.0)`);
  }
  const st = stride(args);
  const rs = rstride(r);
  const writes = [];
  for (let j = 0; j < r; j++) {
    writes.push(`results[o + ${j}u] = ${comp("d.v", r, j)};`);
  }
  for (let k = 0; k < 3; k++) {
    for (let j = 0; j < r; j++) {
      writes.push(`results[o + ${r + k * r + j}u] = ${comp(`d.d[${k}]`, r, j)};`);
    }
  }
  H.forEach((h, hi) => {
    for (let k = 0; k < 3; k++) {
      const e = ["vec3f(1.0, 0.0, 0.0)", "vec3f(0.0, 1.0, 0.0)", "vec3f(0.0, 0.0, 1.0)"][k];
      [1, -1].forEach((sign, si) => {
        const f = `f${hi}${k}${si}`;
        writes.push(`let ${f} = eval(b, P + ${sign * h} * ${e}).v;`);
        for (let j = 0; j < r; j++) {
          writes.push(`results[o + ${4 * r + ((hi * 3 + k) * 2 + si) * r + j}u] = ${comp(f, r, j)};`);
        }
      });
    }
  });
  return `${K.helperPrelude()}
${[...helpers.values()].join("\n")}
@group(0) @binding(0) var<storage, read> items: array<f32>;
@group(0) @binding(1) var<storage, read_write> results: array<f32>;
${argFns.join("\n")}
fn eval(b: u32, P: vec3f) -> D${r} {
  return ${fn}(${call.join(", ")});
}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  let count = arrayLength(&results) / ${rs}u;
  if (id.x >= count) { return; }
  let b = id.x * ${st}u;
  let o = id.x * ${rs}u;
  let P = vec3f(items[b], items[b + 1u], items[b + 2u]);
  let d = eval(b, P);
  ${writes.join("\n  ")}
}`;
}

let seed = 777;
function rnd() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 4294967296;
}
const range = (r) => (rnd() * 2 - 1) * r;

const HAZARDS = [0, 1, -1, -0.5, 1e-30, -1e-30, 1e30, 80];
const SMOOTH = 400;

/** Random items, then hazard items with P = 0 and each argument's c drawn from HAZARDS. */
function itemsFor(op, args) {
  const items = [];
  for (let i = 0; i < SMOOTH; i++) {
    const it = [range(1), range(1), range(1)];
    args.forEach((s, a) => {
      const away = AWAY_FROM_ZERO[op]?.includes(a);
      for (let k = 0; k < s; k++) it.push(away ? Math.sign(range(1)) * (1.5 + rnd()) : range(2));
      for (let k = 0; k < 3 * s; k++) it.push(range(away ? 0.2 : 1));
    });
    items.push(it);
  }
  const combos = HAZARDS.length ** args.length;
  for (let h = 0; h < combos; h++) {
    const it = [0, 0, 0];
    let rest = h;
    for (const s of args) {
      const c = HAZARDS[rest % HAZARDS.length];
      rest = Math.floor(rest / HAZARDS.length);
      for (let k = 0; k < s; k++) it.push(c);
      for (let k = 0; k < 3 * s; k++) it.push(range(1));
    }
    items.push(it);
  }
  return items;
}

const runs = [];
for (const [op, sizes, argsOf, resOf] of OPS) {
  for (const n of sizes) {
    const args = argsOf(n);
    runs.push({ name: `${op} ${n}`, op, n, r: resOf(n), args, code: moduleFor(op, n), items: itemsFor(op, args) });
  }
}

const probe = `(async (runs) => {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const out = [];
  try {
    for (const run of runs) {
      const mod = device.createShaderModule({ code: run.code });
      const errs = (await mod.getCompilationInfo()).messages.filter((m) => m.type === "error").map((m) => m.lineNum + ": " + m.message);
      if (errs.length > 0) { out.push({ name: run.name, error: errs.join("\\n") }); continue; }
      const pipe = await device.createComputePipelineAsync({ layout: "auto", compute: { module: mod, entryPoint: "main" } });
      const data = new Float32Array(run.items.flat());
      const items = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(items, 0, data);
      const size = run.items.length * run.rstride * 4;
      const res = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const back = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const bg = device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: items } }, { binding: 1, resource: { buffer: res } }] });
      const enc = device.createCommandEncoder();
      const pass = enc.beginComputePass();
      pass.setPipeline(pipe);
      pass.setBindGroup(0, bg);
      pass.dispatchWorkgroups(Math.ceil(run.items.length / 64));
      pass.end();
      enc.copyBufferToBuffer(res, 0, back, 0, size);
      device.queue.submit([enc.finish()]);
      await back.mapAsync(GPUMapMode.READ);
      // NaN and infinity don't survive JSON, so they come back as strings
      out.push({ name: run.name, values: Array.from(new Float32Array(back.getMappedRange()), (x) => (Number.isFinite(x) ? x : String(x))) });
    }
  } finally {
    device.destroy();
  }
  return out;
})`;

const cdp = await connectApp(process.argv.slice(2).filter((a) => a !== "--verbose"));
let results;
try {
  const payload = runs.map((r) => ({ name: r.name, code: r.code, items: r.items, rstride: rstride(r.r) }));
  const res = await cdp.send("Runtime.evaluate", { expression: `${probe}(${JSON.stringify(payload)})`, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
  }
  results = res.result.value;
} finally {
  cdp.close();
}

let failed = false;
for (const run of runs) {
  const got = results.find((x) => x.name === run.name);
  if (got.error !== undefined) {
    failed = true;
    console.log(`FAIL ${run.name}: doesn't compile\n${got.error}`);
    continue;
  }
  const v = got.values.map(Number);
  const rs = rstride(run.r);
  const r = run.r;
  let checked = 0;
  let skipped = 0;
  let worst = 0;
  const problems = [];
  for (let i = 0; i < run.items.length; i++) {
    const o = i * rs;
    const value = v.slice(o, o + r);
    const d = v.slice(o + r, o + 4 * r);
    const hazard = i >= SMOOTH;
    if (value.every(Number.isFinite) && !d.every(Number.isFinite) && !UNBOUNDED.has(run.op)) {
      problems.push(`non-finite derivative at ${JSON.stringify(run.items[i].slice(3, 3 + run.args[0]))}…`);
      continue;
    }
    if (hazard || !value.every(Number.isFinite)) {
      continue;
    }
    // f at P ± h along axis k, component j, for step hi
    const at = (hi, k, si, j) => v[o + 4 * r + ((hi * 3 + k) * 2 + si) * r + j];
    for (let k = 0; k < 3; k++) {
      for (let j = 0; j < r; j++) {
        const f0 = value[j];
        const central = H.map((h, hi) => (at(hi, k, 0, j) - at(hi, k, 1, j)) / (2 * h));
        const scale = 1 + Math.abs(central[0]);
        // a kink or jump within a step shows as forward and backward slopes that disagree
        const fwd = (at(1, k, 0, j) - f0) / H[1];
        const bwd = (f0 - at(1, k, 1, j)) / H[1];
        const smooth =
          central.every(Number.isFinite) &&
          Math.abs(central[0] - central[1]) <= 1e-2 * scale &&
          Math.abs(fwd - bwd) <= 1e-2 * scale;
        if (!smooth) {
          skipped++;
          continue;
        }
        checked++;
        const got = d[k * r + j];
        const err = Math.abs(got - central[0]) / scale;
        worst = Math.max(worst, err);
        if (err > 2e-2) {
          problems.push(`d ${got} but differences give ${central[0]} (item ${i}, axis ${k}, component ${j})`);
        }
      }
    }
  }
  if (checked < skipped) {
    problems.push(`only ${checked} entries smooth enough to check, ${skipped} skipped`);
  }
  failed ||= problems.length > 0;
  if (problems.length > 0 || verbose) {
    console.log(`${problems.length > 0 ? "FAIL" : "ok  "} ${run.name}: ${checked} checked, ${skipped} skipped, worst ${worst.toExponential(1)}${problems.length > 0 ? `\n  ${problems.slice(0, 4).join("\n  ")}` : ""}`);
  }
}
console.log(failed ? "dual_check: FAILED" : `dual_check: ${runs.length} helpers ok`);
process.exit(failed ? 1 : 0);
