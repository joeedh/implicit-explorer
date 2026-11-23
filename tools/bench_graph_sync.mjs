#!/usr/bin/env node
/**
 * Times how long the node editor takes to sync a freshly built graph, in the running app.
 *
 *   node tools/bench_graph_sync.mjs [--runs N] [--port N | --profile DIR]
 *
 * Reloads the page once, waits for the renderer to go idle, and makes one warm-up run that also
 * arranges the nodes with the graph view's arrangeNodes(). Each run then builds a 60-node
 * implicit graph (20 shapes, each transformed and smooth-unioned into a chain) at those
 * positions and times graphChanged() plus the next 30 animation frames. The render views are
 * detached during each run, so shader compiles and rendering stay out of the timing.
 *
 * syncMs is the blocking graphChanged() call. totalMs adds the 30 frames, so it includes at
 * least 30 frame intervals of waiting. Compare builds by alternating them: the machine's speed
 * changes between sessions.
 *
 * Prints one JSON line per run and a summary line with the medians.
 */
import { connectApp } from "./cdp.mjs";

const args = process.argv.slice(2);
const runsAt = args.indexOf("--runs");
const runs = runsAt >= 0 ? Number(args[runsAt + 1]) : 3;
const cdpArgs = runsAt >= 0 ? args.filter((_, i) => i !== runsAt && i !== runsAt + 1) : args;

/** Evaluates to one run's timings; `arrange` also lays the nodes out for the next runs. */
const buildAndTime = (arrange) => `(async () => {
  const d = window._debug, st = window._appstate, g = st.document.implicitGraph;
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const renderer = d.renderer();
  const views = [...renderer.views];
  for (const v of views) renderer.removeView(v);
  for (const n of [...g.nodes]) g.remove(n);
  st.graphChanged();
  for (let i = 0; i < 5; i++) await frame();

  const mk = (type) => {
    const n = new (d.nodeClass(type))();
    const pos = window.__benchPositions?.[g.nodes.length];
    if (pos) { n.pos[0] = pos[0]; n.pos[1] = pos[1]; }
    g.add(n);
    return n;
  };
  const out = mk("ImpOutput");
  let prev;
  for (let i = 0; i < 20; i++) {
    const shape = mk(i % 2 ? "ImpTorus" : "ImpBox");
    const xf = mk("ImpTransform");
    g.connect(shape.outputs.shape, xf.inputs.shape);
    if (prev) {
      const u = mk("ImpSmoothUnion");
      g.connect(prev, u.inputs.a);
      g.connect(xf.outputs.shape, u.inputs.b);
      prev = u.outputs.shape;
    } else {
      prev = xf.outputs.shape;
    }
  }
  g.connect(prev, out.inputs.shape);

  const t0 = performance.now();
  st.graphChanged();
  const syncMs = Math.round(performance.now() - t0);
  let longest = 0;
  for (let i = 0; i < 30; i++) {
    const a = performance.now();
    await frame();
    longest = Math.max(longest, performance.now() - a);
  }
  const totalMs = Math.round(performance.now() - t0);

  let arrangeMs;
  if (${arrange}) {
    const editor = [...st.screen.sareas].map((s) => s.area).find((a) => a.tagName === "IMPLICIT-EDITOR-X");
    const a0 = performance.now();
    await editor.view.arrangeNodes();
    arrangeMs = Math.round(performance.now() - a0);
    window.__benchPositions = [...g.nodes].map((n) => [n.pos[0], n.pos[1]]);
    for (let i = 0; i < 10; i++) await frame();
  }

  for (const v of views) renderer.addView(v);
  return { totalMs, syncMs, longestFrameMs: Math.round(longest), arrangeMs, nodes: g.nodes.length };
})()`;

async function evaluate(cdp, expression) {
  const r = await cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  }
  return r.result.value;
}

async function waitForApp(cdp) {
  for (let i = 0; i < 100; i++) {
    const ready = await evaluate(cdp, "!!(window._appstate && window._appstate.document && window._debug)").catch(() => false);
    if (ready) {
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("The app didn't start within 10 s of the reload");
}

async function waitForRendererIdle(cdp) {
  for (let i = 0; i < 300; i++) {
    const idle = await evaluate(cdp, `(() => { const s = window._debug.renderStats(); return !s.looping && s.compile !== "compiling"; })()`);
    if (idle) {
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("The renderer didn't go idle within 30 s");
}

let cdp = await connectApp(cdpArgs);
await cdp.send("Page.reload", {});
cdp.close();
// the reload drops the old connection's page context; let it settle, then reconnect
await new Promise((r) => setTimeout(r, 1000));
cdp = await connectApp(cdpArgs);

const totals = [];
const syncs = [];
try {
  await waitForApp(cdp);
  await waitForRendererIdle(cdp);
  const warmUp = await evaluate(cdp, buildAndTime(true));
  console.log(JSON.stringify({ warmUp: true, ...warmUp }));
  for (let i = 0; i < runs; i++) {
    await waitForRendererIdle(cdp);
    const result = await evaluate(cdp, buildAndTime(false));
    totals.push(result.totalMs);
    syncs.push(result.syncMs);
    console.log(JSON.stringify({ run: i + 1, ...result }));
  }
} finally {
  cdp.close();
}

const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
console.log(
  JSON.stringify({ runs, medianSyncMs: median(syncs), medianMs: median(totals), minMs: totals[0], maxMs: totals[totals.length - 1] })
);
