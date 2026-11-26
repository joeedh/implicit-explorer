#!/usr/bin/env node
/**
 * The slope bounds and continuity checks of plan 0009, on the CPU (no GPU, no app).
 *
 *   node tools/noise_bounds.mjs [--check] [--quick]
 *
 * It prints:
 *   1. each lattice basis's exact worst-case slope L₀ over every hash outcome, with and without
 *      its scale factor, against the largest slope the real hash reaches
 *   2. the simplex scale that maps the basis to about -1..1
 *   3. adversarial continuity searches: Worley's 27 cells, simplex's four corners, Rock
 *      Detail's eight corners
 *   4. the Noise node's octave bound as a table, and finite differences against it
 *   5. Cells' bounds against finite differences
 *   6. Rock Detail's 1-Lipschitz check
 *   7. how much of 0..1 each kind and style uses
 * With --check it exits 1 if any check fails. --quick uses coarser grids. The modules in
 * tools/noise_bounds/ hold the ports of the WGSL and the searches.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODELS, exactL0 } from "./noise_bounds/exact.mjs";
import { rockSearch, simplexSearch, worleySearch } from "./noise_bounds/continuity.mjs";
import { CONTRAST, L0, L0_RAW, STYLE, STYLE_NAME, noiseValue, octaveBound, octaveNoise } from "./noise_bounds/octaves.mjs";
import { CELLS_MAX_JITTER, SCALE, cells, cornerNoise, rng, sdfRock, simplexNoise } from "./noise_bounds/ports.mjs";

export { octaveBound, L0, L0_RAW };

const KINDS = ["gradient", "value", "simplex"];
const failures = [];
const fail = (msg) => {
  failures.push(msg);
  console.log(`  FAIL: ${msg}`);
};
const fmt = (v, d = 4) => (typeof v === "number" ? v.toFixed(d) : String(v));
const quantile = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
const randPoint = (rand, r) => [0, 1, 2].map(() => (rand() * 2 - 1) * r);

/** 1. Exact L₀ per basis, and the largest slope the hash reaches at random points. */
function baseBounds(quick) {
  console.log("\n1. Base bounds L0 (worst case over every hash outcome)");
  const out = {};
  const rand = rng(1);
  for (const kind of KINDS) {
    const t = Date.now();
    const r = exactL0(MODELS[kind], quick ? { tol: 0.01, maxDepth: 5 } : {});
    let measured = 0;
    for (let i = 0; i < (quick ? 50000 : 300000); i++) {
      const q = randPoint(rand, 1000);
      const g = (kind === "simplex" ? simplexNoise(q) : cornerNoise(kind, q)).g;
      measured = Math.max(measured, Math.hypot(...g));
    }
    out[kind] = { ...r, measured };
    console.log(
      `  ${kind.padEnd(8)} raw: achieved ${fmt(r.lb)}, rigorous bound ${fmt(r.ub)}, at x = [${r.x.map((v) => fmt(v, 3))}]` +
        ` (${r.evaluated} boxes, ${((Date.now() - t) / 1000).toFixed(1)} s)`
    );
    console.log(
      `           scale ${SCALE[kind]}: bound ${fmt(r.ub * SCALE[kind])}; random hash max ${fmt(measured * SCALE[kind])};` +
        ` exact / measured = ${fmt(r.lb / measured, 2)}; tool constant L0_RAW = ${L0_RAW[kind]}`
    );
    if ((quick ? r.lb : r.ub) > L0_RAW[kind]) {
      fail(`${kind}: the ${quick ? "achieved slope" : "bound"} ${fmt(quick ? r.lb : r.ub)} exceeds L0_RAW ${L0_RAW[kind]} in noise_bounds/octaves.mjs`);
    }
    if (measured > r.lb * (1 + 1e-9)) {
      fail(`${kind}: the hash reached ${measured}, above the exact worst case ${r.lb}`);
    }
  }
  return out;
}

/** 2. The simplex scale from the 99.9th percentile of |n|. */
function simplexScale(base, quick) {
  console.log("\n2. Simplex scale");
  const rand = rng(2);
  const vals = [];
  for (let i = 0; i < (quick ? 200000 : 2000000); i++) {
    vals.push(Math.abs(simplexNoise(randPoint(rand, 1000)).v));
  }
  vals.sort((a, b) => a - b);
  const p999 = quantile(vals, 0.999);
  const rec = 1 / p999;
  const recRounded = Math.round(rec * 10) / 10;
  console.log(`  raw |n|: p99 ${fmt(quantile(vals, 0.99), 5)}, p99.9 ${fmt(p999, 5)}, max seen ${fmt(vals[vals.length - 1], 5)}`);
  console.log(`  recommended SIMPLEX_SCALE = ${recRounded} (1/p99.9 = ${fmt(rec, 3)}); current ${SCALE.simplex}`);
  console.log(`  L0 with ${recRounded}: ${fmt(base.simplex.ub * recRounded)}; with the current ${SCALE.simplex}: ${fmt(base.simplex.ub * SCALE.simplex)}`);
  if (Math.abs(SCALE.simplex * p999 - 1) > 0.1) {
    fail(`SIMPLEX_SCALE ${SCALE.simplex} maps the 99.9th percentile to ${fmt(SCALE.simplex * p999, 3)}, not about 1`);
  }
}

/** 3. The continuity searches. */
function continuity(base, quick) {
  console.log("\n3. Continuity (adversarial)");
  console.log("  Worley, 27 cells against 5x5x5, every feature point anywhere within its jitter:");
  for (const j of [0.25, 0.3, 0.35, 0.4, 0.5]) {
    const r = worleySearch(j, quick ? 32 : 64);
    const p = (v) => `[${v.map((x) => fmt(x, 3))}]`;
    console.log(
      `    j = ${j}: worst F1 error ${fmt(r.e1)} at ${p(r.p1)}, F2 error ${fmt(r.e2)} at ${p(r.p2)}; ` +
        `margins ${fmt(r.m1)} / ${fmt(r.m2)} (proof needs < ${fmt(-2 * r.rho)}): ` +
        (r.proofF1 && r.proofF2 ? "proved exact" : r.e1 > 0 || r.e2 > 0 ? "WRONG" : "not proved")
    );
    if (j === CELLS_MAX_JITTER && !(r.proofF1 && r.proofF2)) {
      fail(`Worley at CELLS_MAX_JITTER = ${j}: the 27-cell search is not exact (F1 error ${fmt(r.e1)}, F2 ${fmt(r.e2)})`);
    }
  }
  const j0 = 0.24;
  const r0 = worleySearch(j0, quick ? 32 : 64);
  console.log(`    j = ${j0}: ${r0.proofF1 && r0.proofF2 ? "proved exact" : "not proved"} (margin ${fmt(r0.m2)})`);

  const s = simplexSearch({ samples: quick ? 20000 : 200000, l0Raw: base.simplex.ub });
  console.log(
    `  Simplex: nearest non-corner vertex at r² = ${fmt(s.minR2, 12)} (vertex [${s.vertex}]), kernel 0.5 → ` +
      (s.minR2 >= 0.5 - 1e-12 ? "its term is zero, continuous" : "JUMP")
  );
  console.log(`    4 corners vs 64 vertices with the hash: max |difference| ${s.bruteDiff}`);
  console.log(`    slope across cell boundaries: max ${fmt(s.maxSlope, 5)} = ${fmt(s.slopeRatio, 3)} of L0 raw`);
  if (s.minR2 < 0.5 - 1e-12 || s.bruteDiff > 1e-12 || s.slopeRatio > 1 + 1e-6) {
    fail("simplex: a vertex outside the four corners contributes, or a boundary jumps");
  }

  const rk = rockSearch(quick ? 64 : 128);
  console.log(
    `  Rock Detail: 8 corners = min over 4x4x4 for every radius <= R* = ${fmt(rk.rStar)} (rigorous ${fmt(rk.rStarRigorous)}), ` +
      `tightest at f = [${rk.at.map((v) => fmt(v, 3))}]`
  );
  console.log(`    worst error at R = 0.5: ${fmt(rk.errorAt(0.5))}, 0.55: ${fmt(rk.errorAt(0.55))}, 0.6: ${fmt(rk.errorAt(0.6))}`);
  console.log(`    the hash at lump size 1: 8 corners minus 64, max ${rk.hashDiff}`);
  if (rk.rStarRigorous < 0.5) {
    fail(`Rock Detail: the 8-corner search isn't proved exact at radius 0.5 (R* >= ${fmt(rk.rStarRigorous)})`);
  }
}

/** 4. The octave bound's table and its finite-difference check. */
function octaves(quick) {
  console.log("\n4. Octave bound L = k·C·|Scale|·L0·Σaᵢfᵢ/A (k = 0.5 for fBm; C =", CONTRAST.join(", "), "by style)");
  const settings = [
    [5, 2, 0.5, 2],
    [1, 1, 0.5, 2],
    [1, 4, 0.5, 2],
    [1, 8, 0.5, 2],
    [1, 4, 1, 2],
    [1, 4.9, 0.7, 1.5],
    [2, 3, 0.5, 1],
    [0.3, 6, 0.25, 4],
    [-2, 2, 0, 3],
  ];
  console.log("  scale detail rough  lac  | " + KINDS.flatMap((k) => STYLE_NAME.map((s) => `${k.slice(0, 4)}/${s.slice(0, 5)}`.padStart(11))).join(""));
  const rand = rng(4);
  let worstRatio = 0;
  let worstAt = "";
  for (const [sc, det, rough, lac] of settings) {
    const cellsTxt = [];
    for (const kind of KINDS) {
      for (const style of [STYLE.FBM, STYLE.RIDGED, STYLE.TURBULENCE]) {
        const L = octaveBound(kind, style, sc, det, rough, lac);
        cellsTxt.push(fmt(L, 2).padStart(11));
        const finest = Math.abs(sc) * Math.min(8, Math.max(1, lac)) ** (Math.trunc(Math.min(8, Math.max(1, det))) - 1);
        const eps = 1e-4 / finest;
        for (let i = 0; i < (quick ? 300 : 2000); i++) {
          const a = randPoint(rand, 20);
          const dir = randPoint(rand, 1);
          const n = Math.hypot(...dir);
          const b = a.map((v, c) => v + (eps * dir[c]) / n);
          const slope = Math.abs(noiseValue(kind, style, a, sc, det, rough, lac) - noiseValue(kind, style, b, sc, det, rough, lac)) / eps;
          if (slope / L > worstRatio) {
            worstRatio = slope / L;
            worstAt = `${kind} ${STYLE_NAME[style]} at scale ${sc}, detail ${det}, roughness ${rough}, lacunarity ${lac}`;
          }
        }
      }
    }
    console.log(`  ${[sc, det, rough, lac].map((v) => String(v).padStart(5)).join(" ")} | ${cellsTxt.join("")}`);
  }
  console.log(`  finite differences: largest slope / L = ${fmt(worstRatio, 3)} (${worstAt})`);
  if (worstRatio > 1 + 1e-6) {
    fail(`octave bound: a finite-difference slope exceeds L by ${fmt(worstRatio, 4)}`);
  }
}

/** 5. Cells: L = Scale for F1 and F2, 2·Scale for F2 − F1. */
function cellsCheck(quick) {
  console.log(`\n5. Cells (jitter ${CELLS_MAX_JITTER}): L = 1, 1, 2 times Scale for F1, F2, F2 - F1`);
  const rand = rng(5);
  const worst = [0, 0, 0];
  for (const sc of [1, 5, 0.5]) {
    const eps = 1e-5 / sc;
    for (let i = 0; i < (quick ? 20000 : 200000); i++) {
      const a = randPoint(rand, 30);
      // half the pairs straddle a cell face
      if (i & 1) {
        const ax = i % 3;
        a[ax] = (Math.round(a[ax] * sc) + (rand() - 0.5) * 1e-6) / sc;
      }
      const dir = randPoint(rand, 1);
      const n = Math.hypot(...dir);
      const b = a.map((v, c) => v + (eps * dir[c]) / n);
      const ca = cells(a.map((v) => v * sc), CELLS_MAX_JITTER);
      const cb = cells(b.map((v) => v * sc), CELLS_MAX_JITTER);
      const vals = [
        [Math.min(ca.f1, 1), Math.min(cb.f1, 1)],
        [Math.min(ca.f2, 1), Math.min(cb.f2, 1)],
        [Math.min(ca.f2 - ca.f1, 1), Math.min(cb.f2 - cb.f1, 1)],
      ];
      vals.forEach(([x, y], k) => {
        worst[k] = Math.max(worst[k], Math.abs(x - y) / eps / (sc * (k === 2 ? 2 : 1)));
      });
    }
  }
  console.log(`  largest slope / L: F1 ${fmt(worst[0], 3)}, F2 ${fmt(worst[1], 3)}, F2 - F1 ${fmt(worst[2], 3)}`);
  if (worst.some((w) => w > 1 + 1e-6)) {
    fail("cells: a finite-difference slope exceeds its bound");
  }
}

/** 6. Rock Detail on a plane stays 1-Lipschitz. */
function rockCheck(quick) {
  console.log("\n6. Rock Detail on a plane: |d(a) - d(b)| / |a - b|");
  const rand = rng(6);
  const settings = [
    [4, 4, 0.8, 0.1, 0.3],
    [1, 8, 1, 0.5, 0.05],
    [10, 3, 1, 2, 1],
    [0.5, 6, 0.3, 0, 0.001],
    [2, 1, 1, 10, 10],
  ];
  let worst = 0;
  for (const [sc, oct, size, band, sm] of settings) {
    const nrm = randPoint(rand, 1);
    const l = Math.hypot(...nrm);
    const plane = (p) => (p[0] * nrm[0] + p[1] * nrm[1] + p[2] * nrm[2]) / l;
    let w = 0;
    for (let i = 0; i < (quick ? 5000 : 50000); i++) {
      // points near the surface, where the lumps are
      const a = randPoint(rand, 3);
      const off = plane(a);
      const p = a.map((v, c) => v - ((off - (rand() - 0.5) * 0.5) * nrm[c]) / l);
      const eps = 10 ** (-1 - 4 * rand()) / sc;
      const dir = randPoint(rand, 1);
      const n = Math.hypot(...dir);
      const q = p.map((v, c) => v + (eps * dir[c]) / n);
      const r = Math.abs(sdfRock(plane(p), p, sc, oct, size, band, sm) - sdfRock(plane(q), q, sc, oct, size, band, sm)) / eps;
      w = Math.max(w, r);
    }
    console.log(`  scale ${sc}, layers ${oct}, size ${size}, band ${band}, smoothness ${sm}: max ${fmt(w, 6)}`);
    worst = Math.max(worst, w);
  }
  if (worst > 1 + 1e-6) {
    fail(`Rock Detail: slope ${fmt(worst, 6)} exceeds 1`);
  }
}

/** 7. How each kind and style uses 0..1, at the node's defaults. */
function ranges(quick) {
  console.log("\n7. Output range at detail 2, roughness 0.5, lacunarity 2 (before the clamp)");
  const rand = rng(8);
  for (const kind of KINDS) {
    for (const style of [STYLE.FBM, STYLE.RIDGED, STYLE.TURBULENCE]) {
      const v = [];
      for (let i = 0; i < (quick ? 20000 : 200000); i++) {
        const raw = octaveNoise(kind, style, randPoint(rand, 500), 2, 0.5, 2);
        v.push(style === STYLE.FBM ? 0.5 + 0.5 * CONTRAST[style] * raw : CONTRAST[style] * raw);
      }
      v.sort((a, b) => a - b);
      const lo = quantile(v, 0.005);
      const hi = quantile(v, 0.995);
      const out = v.filter((x) => x < 0 || x > 1).length / v.length;
      // the contrast that would put the 0.5% tails at the ends of 0..1
      const c = style === STYLE.FBM ? CONTRAST[style] * Math.min(0.5 / (0.5 - lo), 0.5 / (hi - 0.5)) : CONTRAST[style] / hi;
      const used = hi - lo;
      console.log(
        `  ${kind.padEnd(8)} ${STYLE_NAME[style].padEnd(10)} p0.5 ${fmt(lo, 3)}, p99.5 ${fmt(hi, 3)}, clipped ${fmt(100 * out, 2)}%` +
          `, uses ${fmt(100 * used, 0)}%${used < 0.6 ? `; contrast C = ${fmt(c, 2)} would fill it` : ""}`
      );
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  const quick = args.includes("--quick");
  const base = baseBounds(quick);
  simplexScale(base, quick);
  continuity(base, quick);
  octaves(quick);
  cellsCheck(quick);
  rockCheck(quick);
  ranges(quick);
  console.log(failures.length ? `\n${failures.length} check(s) failed` : "\nAll checks passed");
  if (args.includes("--check") && failures.length) {
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
