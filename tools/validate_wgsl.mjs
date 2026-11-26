#!/usr/bin/env node
/**
 * Compiles WGSL modules in the running app (WebGPU is only available there) and reports
 * getCompilationInfo errors. With no file arguments it checks the codegen goldens in
 * tests/golden/wgsl/, which the codegen tests keep current.
 *
 *   node tools/validate_wgsl.mjs [--port N | --profile DIR] [--kernel] [file.wgsl ...]
 *
 * Each module gets the params declaration the renderer would prepend and a small entry
 * point. With --kernel it gets the renderer's own header and kernels instead, so each is
 * compiled twice, and the denoiser's shader is checked too. Exits 1 on any error.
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

const withKernels = args.includes("--kernel");
if (withKernels) {
  args.splice(args.indexOf("--kernel"), 1);
}

const goldenDir = path.join(repoRoot, "tests", "golden", "wgsl");
const files = args.length > 0 ? args : fs.readdirSync(goldenDir).filter((f) => f.endsWith(".wgsl")).map((f) => path.join(goldenDir, f));

// The declaration lives in the codegen; read it from there so the two can't drift.
const preludeSrc = fs.readFileSync(path.join(repoRoot, "src", "graph", "codegen", "prelude.ts"), "utf8");
const header = ["PARAMS_DECL", "WAVELET_DECL"].map((n) => new RegExp(`${n} = "([^"]+)"`).exec(preludeSrc)[1]).join("\n");
const headerLines = header.split("\n").length;

// An entry point that reaches every generated function, so the pipeline compile (the
// backend's, after Tint's validation) covers them all.
const stub = `
@group(0) @binding(1) var<storage, read_write> xm_sink: array<f32>;
@compute @workgroup_size(1) fn xm_validate() {
  let h = sdf_root(vec3f(params[0].x, 0.0, 0.0));
  let s = eval_material(h.mat, ShadeInput(h.plocal, h.plocal, vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)));
  xm_sink[0] = h.d + s.roughness + s.base_color.x;
}`;

const modules = [];
const kernels = withKernels ? await loadKernels() : undefined;
for (const f of files) {
  const name = path.basename(f);
  const code = fs.readFileSync(f, "utf8");
  if (kernels === undefined) {
    modules.push({ name, code: `${header}\n${code}${stub}`, entries: ["xm_validate"], lines: headerLines, expectFail: false });
    continue;
  }
  for (const kind of ["PREVIEW_KERNEL", "PATH_KERNEL"]) {
    modules.push({ name: `${name} ${kind}`, code: `${kernels.TRACE_HEADER}${code}${kernels[kind]}`, entries: ["trace"], lines: kernels.TRACE_HEADER_LINES, expectFail: false });
  }
}
if (kernels !== undefined) {
  modules.push({ name: "denoiser", code: kernels.DENOISE_SHADER, entries: ["prepare", "filter_pass", "finish"], lines: 0, expectFail: false });
}
// A negative control: plain literals are const-evaluated, so this must be rejected.
modules.push({
  name: "control: const division by zero is rejected",
  code: `${header}\nfn sdf_root(p: vec3f) -> f32 { return 1.0 / 0.0; }`,
  entries: [],
  lines: headerLines,
  expectFail: true,
});

const probe = `(async (modules) => {
  const adapter = await navigator.gpu.requestAdapter();
  const device = await adapter.requestDevice();
  const out = [];
  for (const m of modules) {
    const t0 = performance.now();
    const mod = device.createShaderModule({ code: m.code });
    const info = await mod.getCompilationInfo();
    const messages = info.messages.map((x) => ({ type: x.type, line: x.lineNum, text: x.message }));
    if (!m.expectFail && !messages.some((x) => x.type === "error")) {
      try {
        for (const entryPoint of m.entries) {
          await device.createComputePipelineAsync({ layout: "auto", compute: { module: mod, entryPoint } });
        }
      } catch (e) {
        messages.push({ type: "error", line: 1, text: "pipeline: " + e.message });
      }
    }
    out.push({ name: m.name, lines: m.lines, expectFail: m.expectFail, ms: Math.round(performance.now() - t0), messages });
  }
  device.destroy();
  return out;
})(${JSON.stringify(modules)})`;

const cdp = await connectApp(cdpArgs);
try {
  const res = await cdp.send("Runtime.evaluate", { expression: probe, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
  }
  let failed = false;
  for (const r of res.result.value) {
    const errors = r.messages.filter((m) => m.type === "error");
    const ok = r.expectFail ? errors.length > 0 : errors.length === 0;
    failed ||= !ok;
    console.log(`${ok ? "ok  " : "FAIL"} ${r.name} (${r.ms} ms)`);
    for (const m of r.expectFail ? [] : r.messages) {
      console.log(`     ${m.type} at line ${m.line - r.lines}: ${m.text}`);
    }
  }
  process.exitCode = failed ? 1 : 0;
} finally {
  cdp.close();
}
