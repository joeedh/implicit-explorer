#!/usr/bin/env node
/**
 * Compiles WGSL modules in the running app (WebGPU is only available there) and reports
 * getCompilationInfo errors. With no file arguments it checks the codegen goldens in
 * tests/golden/wgsl/, which the codegen tests keep current.
 *
 *   node tools/validate_wgsl.mjs [--port N | --profile DIR] [file.wgsl ...]
 *
 * Each module gets the params declaration the renderer would prepend. Exits 1 on any error.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connectApp } from "./cdp.mjs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const args = process.argv.slice(2);
const cdpArgs = [];
for (const flag of ["--port", "--profile"]) {
  const i = args.indexOf(flag);
  if (i >= 0) {
    cdpArgs.push(...args.splice(i, 2));
  }
}

const goldenDir = path.join(repoRoot, "tests", "golden", "wgsl");
const files = args.length > 0 ? args : fs.readdirSync(goldenDir).filter((f) => f.endsWith(".wgsl")).map((f) => path.join(goldenDir, f));

// The declaration lives in the codegen; read it from there so the two can't drift.
const preludeSrc = fs.readFileSync(path.join(repoRoot, "src", "graph", "codegen", "prelude.ts"), "utf8");
const header = /PARAMS_DECL = "([^"]+)"/.exec(preludeSrc)[1];

// An entry point that reaches every generated function, so the pipeline compile (the
// backend's, after Tint's validation) covers them all.
const stub = `
@group(0) @binding(1) var<storage, read_write> xm_sink: array<f32>;
@compute @workgroup_size(1) fn xm_validate() {
  let h = sdf_root(vec3f(params[0].x, 0.0, 0.0));
  let s = eval_material(h.mat, ShadeInput(h.plocal, h.plocal, vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0)));
  xm_sink[0] = h.d + s.roughness + s.base_color.x;
}`;

const modules = files.map((f) => ({
  name: path.basename(f),
  code: `${header}\n${fs.readFileSync(f, "utf8")}${stub}`,
  expectFail: false,
}));
// A negative control: plain literals are const-evaluated, so this must be rejected.
modules.push({
  name: "control: const division by zero is rejected",
  code: `${header}\nfn sdf_root(p: vec3f) -> f32 { return 1.0 / 0.0; }`,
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
        await device.createComputePipelineAsync({ layout: "auto", compute: { module: mod, entryPoint: "xm_validate" } });
      } catch (e) {
        messages.push({ type: "error", line: 1, text: "pipeline: " + e.message });
      }
    }
    out.push({ name: m.name, expectFail: m.expectFail, ms: Math.round(performance.now() - t0), messages });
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
      // line numbers include the one-line header
      console.log(`     ${m.type} at line ${m.line - 1}: ${m.text}`);
    }
  }
  process.exitCode = failed ? 1 : 0;
} finally {
  cdp.close();
}
