#!/usr/bin/env node
/**
 * Times every sample in the running app: the codegen, the pipeline builds, and the GPU cost of
 * one sample over a million pixels in each mode (plan 0009, Phase 3).
 *
 *   node tools/time_samples.mjs [--port N | --profile DIR] [name...]
 *
 * It replaces the app's document, and refuses to while that has unsaved changes. The GPU
 * numbers are the renderer's own estimate, so they're for comparing samples on one machine.
 */
import fs from "node:fs";
import { connectApp } from "./cdp.mjs";

const PREVIEW = 0;
const PATH_TRACE = 1;

const args = process.argv.slice(2);
const option = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args.splice(i, 2) : [];
};
const cdp = await connectApp([...option("--port"), ...option("--profile")]);
await cdp.send("Runtime.enable");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function evaluate(expression) {
  const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  }
  return r.result.value;
}
const set = (settings) =>
  evaluate(`(() => { Object.assign(_appstate.document.renderSettings, ${JSON.stringify(settings)}); _debug.kickRender(); })()`);

/** Waits until the view has all its samples, then returns the stats. */
async function finished(kind, timeout) {
  const end = Date.now() + timeout;
  await sleep(400);
  for (;;) {
    const s = await evaluate("_debug.renderStats()");
    const v = s.views[0];
    if (v && v.kind === kind && v.stage === "full" && v.samples >= v.target && !s.looping && s.inFlight === 0) {
      return s;
    }
    if (Date.now() > end) {
      throw new Error(`didn't finish: ${JSON.stringify({ compile: s.compile, view: v })}`);
    }
    await sleep(200);
  }
}

if (await evaluate("_appstate.files.dirty")) {
  console.error("The app has unsaved changes. Save them, or start another instance and give its --port.");
  process.exit(2);
}
const base = new URL("../samples/", import.meta.url);
const names = args.length > 0 ? args : fs.readdirSync(base).map((f) => f.replace(/\.implicit$/, ""));
await evaluate("void (_appstate.files.host.askUnsaved = async () => 'discard')");

const ms = (x) => (x === undefined ? "-" : x >= 100 ? x.toFixed(0) : x.toFixed(1));
console.log("sample       size  codegen  build preview  build path  preview ms/Mpx  path ms/Mpx");
for (const name of names) {
  try {
    if (!(await evaluate(`_debug.openSample(${JSON.stringify(name)})`))) {
      throw new Error("didn't open");
    }
    const t0 = Date.now();
    await set({ debugView: 0, mode: PREVIEW, previewSamples: 8 });
    const p = await finished("preview", 180000);
    const previewWall = Date.now() - t0;
    await set({ debugView: 0, mode: PATH_TRACE, targetSamples: 16 });
    const t = await finished("path", 300000);
    console.log(
      [
        name.padEnd(10),
        String(p.expandedSize + p.materialSize).padStart(6),
        ms(p.compileMs).padStart(8),
        ms(p.buildMs).padStart(13),
        ms(t.buildMs).padStart(11),
        ms(p.views[0].msPerMpx).padStart(15),
        ms(t.views[0].msPerMpx).padStart(12),
        `  (preview ${(previewWall / 1000).toFixed(1)} s to the end)`,
      ].join(" ")
    );
  } catch (e) {
    console.log(`FAIL ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}
await evaluate("_appstate.files.newFile().then(() => 1)");
cdp.close();
