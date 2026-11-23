#!/usr/bin/env node
/**
 * Opens every sample in the running app and renders it to the end in both modes.
 *
 *   node tools/smoke_samples.mjs [--port N | --profile DIR] [--out DIR] [name...]
 *
 * Fails on a compile message, a console error, a sample that doesn't finish, a shape that covers
 * too little of the canvas, or a flat or black image. --out keeps a screenshot of each.
 * It replaces the app's document, and refuses to while that has unsaved changes.
 */
import fs from "node:fs";
import path from "node:path";
import { connectApp } from "./cdp.mjs";

const PREVIEW = 0;
const PATH_TRACE = 1;
const DEBUG_NORMALS = 2;
const MIN_COVERAGE = 0.2;
/** Enough to see every kernel run; the samples' own targets take longer. */
const PATH_SAMPLES = 48;

const args = process.argv.slice(2);
const option = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args.splice(i, 2) : [];
};
const cdp = await connectApp([...option("--port"), ...option("--profile")]);
const out = option("--out")[1];

const errors = [];
cdp.onEvent = (m) => {
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
    errors.push(m.params.args.map((a) => a.value ?? a.description ?? a.type).join(" "));
  } else if (m.method === "Runtime.exceptionThrown") {
    errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  }
};
await cdp.send("Runtime.enable");
await cdp.send("Page.enable");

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

/** Waits until the view has all its samples, and the denoised image if there's to be one. */
async function finished(kind, timeout) {
  const end = Date.now() + timeout;
  await sleep(400);
  for (;;) {
    const s = await evaluate("_debug.renderStats()");
    const v = s.views[0];
    if (v && v.kind === kind && v.stage === "full" && v.samples >= v.target && !s.looping && s.inFlight === 0) {
      return;
    }
    if (Date.now() > end) {
      throw new Error(`didn't finish: ${JSON.stringify({ compile: s.compile, view: v })}`);
    }
    await sleep(200);
  }
}

/** A screenshot of the render canvas, as a base64 PNG. */
async function canvasShot() {
  const clip = await evaluate(`(() => {
    const find = (n) => {
      if (n.tagName === "CANVAS" && n.getBoundingClientRect().height > 300) return n;
      for (const c of [...(n.shadowRoot?.children ?? []), ...(n.children ?? [])]) { const r = find(c); if (r) return r; }
    };
    const area = _appstate.screen.sareas.find((s) => s.area.constructor.name === "RenderEditor").area;
    const r = find(area).getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 };
  })()`);
  return (await cdp.send("Page.captureScreenshot", { format: "png", clip })).data;
}

/** Share of pixels that differ between two screenshots, and the first one's mean and spread. */
const compare = (a, b) =>
  evaluate(`(async () => {
    const pixels = async (data) => {
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const ctx = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      return ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    };
    const a = await pixels("${a}"), b = await pixels("${b}");
    let differ = 0, sum = 0, sq = 0;
    const n = a.length / 4;
    for (let i = 0; i < a.length; i += 4) {
      if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 12) differ++;
      const l = (a[i] + a[i + 1] + a[i + 2]) / 765;
      sum += l; sq += l * l;
    }
    return { coverage: differ / n, mean: sum / n, spread: Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2)) };
  })()`);

function keep(name, data) {
  if (out !== undefined) {
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(data, "base64"));
  }
}

if (await evaluate("_appstate.files.dirty")) {
  console.error("The app has unsaved changes. Save them, or start another instance and give its --port.");
  process.exit(2);
}
const base = new URL("../samples/", import.meta.url);
const names = args.length > 0 ? args : fs.readdirSync(base).map((f) => f.replace(/\.implicit$/, ""));

// opening a sample must not ask about the settings this script changes
await evaluate("void (_appstate.files.host.askUnsaved = async () => 'discard')");
await evaluate("_appstate.files.newFile().then(() => 1)");
await evaluate(`(() => {
  const g = _appstate.document.implicitGraph;
  for (const n of g.nodes.filter((n) => n.def.typeName === "ImpSphere")) g.remove(n);
  _appstate.graphChanged();
})()`);
await set({ debugView: DEBUG_NORMALS, mode: PREVIEW, previewSamples: 4 });
await finished("preview", 20000);
const empty = await canvasShot();

let failed = 0;
for (const name of names) {
  errors.length = 0;
  const problems = [];
  const notes = [];
  try {
    if (!(await evaluate(`_debug.openSample(${JSON.stringify(name)})`))) {
      throw new Error("didn't open");
    }
    await set({ debugView: DEBUG_NORMALS, mode: PREVIEW, previewSamples: 4 });
    await finished("preview", 60000);
    const { coverage } = await compare(await canvasShot(), empty);
    notes.push(`covers ${(coverage * 100).toFixed(0)}%`);
    if (coverage < MIN_COVERAGE) {
      problems.push("covers too little of the canvas");
    }
    for (const [kind, settings] of [
      ["preview", { debugView: 0, mode: PREVIEW, previewSamples: 32 }],
      ["path", { debugView: 0, mode: PATH_TRACE, targetSamples: PATH_SAMPLES }],
    ]) {
      const t = Date.now();
      await set(settings);
      await finished(kind, 180000);
      await sleep(300);
      const shot = await canvasShot();
      keep(`${name}_${kind}`, shot);
      const { mean, spread } = await compare(shot, empty);
      notes.push(`${kind} ${((Date.now() - t) / 1000).toFixed(1)} s, mean ${mean.toFixed(2)}, spread ${spread.toFixed(2)}`);
      if (mean < 0.03 || mean > 0.97 || spread < 0.03) {
        problems.push(`the ${kind} image is flat, black or white`);
      }
    }
    const messages = await evaluate("_debug.compileDocument(_appstate.document).messages.map((m) => m.message)");
    problems.push(...messages, ...errors);
  } catch (e) {
    problems.push(e.message, ...errors);
  }
  failed += problems.length > 0 ? 1 : 0;
  console.log(`${problems.length > 0 ? "FAIL" : "ok  "} ${name}: ${notes.join("; ")}`);
  problems.forEach((p) => console.log(`     ${p}`));
}
await evaluate("_appstate.files.newFile().then(() => 1)");
cdp.close();
process.exitCode = failed > 0 ? 1 : 0;
