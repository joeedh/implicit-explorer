/**
 * Adversarial continuity searches for the noises whose search over neighbouring cells is only
 * exact under a condition: Worley's 27 cells, simplex's four corners, Rock Detail's eight
 * corners. A grid search with a Lipschitz margin proves the condition holds; a hash sample
 * can only find a failure.
 */
import { hash3, rng, simplexBrute, simplexFrame, simplexNoise, rockBase } from "./ports.mjs";
import { SIMPLEX_OFFS, unskew } from "./exact.mjs";

const SQRT3 = Math.sqrt(3);

/** The two smallest of a list. */
function two(list) {
  let a = Infinity;
  let b = Infinity;
  for (const v of list) {
    if (v < a) {
      b = a;
      a = v;
    } else if (v < b) {
      b = v;
    }
  }
  return [a, b];
}

const OFFSETS_5 = [];
for (let k = 0; k < 125; k++) {
  OFFSETS_5.push([(k % 5) - 2, (Math.trunc(k / 5) % 5) - 2, Math.trunc(k / 25) - 2]);
}
const INNER = OFFSETS_5.filter((o) => o.every((v) => Math.abs(v) <= 1));
const OUTER = OFFSETS_5.filter((o) => o.some((v) => Math.abs(v) > 1));

/**
 * Worley at point p of cell 0, with every feature point anywhere in its box (cell centre ± j):
 * the 27 cells' points as far from p as they can be, the outer cells' as near.
 *   - m1, m2: F1 or F2 of the 27 cells minus the nearest outer point. Either > 0 means a
 *     configuration exists where the 27-cell search is wrong.
 *   - e1, e2: the largest error, F of the 27 cells minus F of the 5×5×5 cells.
 */
function worleyAt(p, j) {
  const far = [];
  const near = [];
  for (const o of INNER) {
    const d = o.map((v, i) => Math.abs(p[i] - (v + 0.5)));
    far.push(Math.hypot(d[0] + j, d[1] + j, d[2] + j));
    near.push(Math.hypot(Math.max(d[0] - j, 0), Math.max(d[1] - j, 0), Math.max(d[2] - j, 0)));
  }
  const outer = OUTER.map((o) => {
    const d = o.map((v, i) => Math.max(Math.abs(p[i] - (v + 0.5)) - j, 0));
    return Math.hypot(d[0], d[1], d[2]);
  });
  const [f1, f2] = two(far);
  const [o1, o2] = two(outer);
  const m1 = f1 - o1;
  const m2 = f2 - o1;
  let e2 = f2 - two([f1, f2, o1, o2])[1];
  // F2's error can be larger with one of the 27 points pulled close, which lowers F1
  if (m2 > 0) {
    for (let c = 0; c < far.length; c++) {
      const [b1, b2] = two(far.map((v, i) => (i === c ? near[c] : v)));
      e2 = Math.max(e2, b2 - two([b1, b2, o1, o2])[1]);
    }
  }
  return { m1, m2, e1: Math.max(0, m1), e2 };
}

/**
 * The grid search over p in [½, 1]³ (the cell's reflections cover the rest). m is
 * 2-Lipschitz in p, so max m + 2ρ < 0 proves the search exact.
 */
export function worleySearch(j, n = 64) {
  const h = 0.5 / n;
  const rho = (h * SQRT3) / 2;
  const worst = { m1: -Infinity, m2: -Infinity, e1: 0, e2: 0, p1: null, p2: null };
  for (let i = 0; i <= n; i++) {
    for (let k = 0; k <= n; k++) {
      for (let l = 0; l <= n; l++) {
        const p = [0.5 + i * h, 0.5 + k * h, 0.5 + l * h];
        const r = worleyAt(p, j);
        worst.m1 = Math.max(worst.m1, r.m1);
        worst.m2 = Math.max(worst.m2, r.m2);
        if (r.e1 > worst.e1 || worst.p1 === null) {
          worst.e1 = r.e1;
          worst.p1 = p;
        }
        if (r.e2 > worst.e2 || worst.p2 === null) {
          worst.e2 = r.e2;
          worst.p2 = p;
        }
      }
    }
  }
  // sharpen the worst errors by a local random search
  const rand = rng(7);
  for (const key of ["e1", "e2"]) {
    let p = worst[key === "e1" ? "p1" : "p2"];
    let step = h;
    for (let it = 0; it < 3000 && worst[key] > 0; it++) {
      const q = p.map((v) => Math.min(Math.max(v + (rand() * 2 - 1) * step, 0), 1));
      const e = worleyAt(q, j)[key];
      if (e > worst[key]) {
        worst[key] = e;
        p = q;
      }
      step = Math.max(step * 0.999, 1e-6);
    }
  }
  return { ...worst, rho, proofF1: worst.m1 + 2 * rho < 0, proofF2: worst.m2 + 2 * rho < 0 };
}

/** The closest point of a convex hull of points to x, by projecting onto each face's affine hull. */
function distToHull(x, verts) {
  let best = Infinity;
  for (let mask = 1; mask < 1 << verts.length; mask++) {
    const vs = verts.filter((_, i) => mask & (1 << i));
    // solve for barycentric weights: minimize |v0 + Σ λᵢ(vᵢ − v0) − x|²
    const e = vs.slice(1).map((v) => v.map((c, i) => c - vs[0][i]));
    const r = x.map((c, i) => c - vs[0][i]);
    const G = e.map((a) => e.map((b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
    const rhs = e.map((a) => a[0] * r[0] + a[1] * r[1] + a[2] * r[2]);
    const lam = solve(G, rhs);
    if (lam === null) {
      continue;
    }
    const l0 = 1 - lam.reduce((s, v) => s + v, 0);
    if (l0 < -1e-12 || lam.some((v) => v < -1e-12)) {
      continue;
    }
    const y = vs[0].map((c, i) => c + lam.reduce((s, l, k) => s + l * e[k][i], 0));
    best = Math.min(best, Math.hypot(y[0] - x[0], y[1] - x[1], y[2] - x[2]));
  }
  return best;
}

/** Gaussian elimination for a small system; null if singular. */
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) {
      if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) {
        piv = r;
      }
    }
    if (Math.abs(M[piv][c]) < 1e-14) {
      return null;
    }
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r !== c) {
        const f = M[r][c] / M[c][c];
        for (let k = c; k <= n; k++) {
          M[r][k] -= f * M[c][k];
        }
      }
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/**
 * Simplex: every lattice vertex other than the cell's four corners must stay at r² ≥ ½ from
 * every point of the cell, so its kernel term is zero. Exact, as the distance from each vertex
 * to the (convex) cell. Then the hash-based checks: the four corners against all 64 nearby
 * vertices, and the largest slope across cell boundaries.
 */
export function simplexSearch({ samples = 200000, l0Raw } = {}) {
  const cell = SIMPLEX_OFFS.map(unskew);
  let minR2 = Infinity;
  let vertex = null;
  for (let k = 0; k < 216; k++) {
    const o = [(k % 6) - 2, (Math.trunc(k / 6) % 6) - 2, Math.trunc(k / 36) - 2];
    if (SIMPLEX_OFFS.some((c) => c[0] === o[0] && c[1] === o[1] && c[2] === o[2])) {
      continue;
    }
    const r2 = distToHull(unskew(o), cell) ** 2;
    if (r2 < minR2) {
      minR2 = r2;
      vertex = o;
    }
  }
  const rand = rng(11);
  let bruteDiff = 0;
  let maxSlope = 0;
  const eps = 1e-6;
  for (let i = 0; i < samples; i++) {
    const q = [0, 1, 2].map(() => (rand() * 2 - 1) * 50);
    const a = simplexNoise(q);
    const b = simplexBrute(q);
    bruteDiff = Math.max(bruteDiff, Math.abs(a.v - b.v));
    // move q onto a skewed-cell plane or an ordering plane, then step across it
    const type = Math.trunc(rand() * 6);
    let nrm;
    if (type < 3) {
      const sk = (q[0] + q[1] + q[2]) / 3;
      const pv = q[type] + sk;
      nrm = [1 / 3, 1 / 3, 1 / 3];
      nrm[type] += 1;
      const t = (Math.round(pv) - pv) / (nrm[0] ** 2 + nrm[1] ** 2 + nrm[2] ** 2);
      for (let c = 0; c < 3; c++) {
        q[c] += t * nrm[c];
      }
    } else {
      const ii = type - 3;
      const jj = (ii + 1) % 3;
      const { x0 } = simplexFrame(q);
      const t = (x0[ii] - x0[jj]) / 2;
      q[ii] -= t;
      q[jj] += t;
      nrm = [0, 0, 0];
      nrm[ii] = 1;
      nrm[jj] = -1;
    }
    const l = Math.hypot(...nrm);
    const lo = simplexNoise(q.map((v, c) => v - (eps * nrm[c]) / l)).v;
    const hi = simplexNoise(q.map((v, c) => v + (eps * nrm[c]) / l)).v;
    maxSlope = Math.max(maxSlope, Math.abs(hi - lo) / (2 * eps));
  }
  return { minR2, vertex, bruteDiff, maxSlope, slopeRatio: l0Raw ? maxSlope / l0Raw : undefined };
}

/**
 * Rock Detail: with radius R at most, the eight corners' spheres give the min over the 4×4×4
 * lattice when no outer sphere can be nearer than the nearest corner. The adversary sets the
 * corners' radii to 0 and the outer ones to R, so the search is exact iff
 *   R ≤ R* = min over f of (nearest outer vertex − nearest corner).
 * The difference is 2-Lipschitz in f, so the grid's R* less 2ρ is a rigorous bound.
 */
export function rockSearch(n = 128) {
  const inner = [];
  const outer = [];
  for (let k = 0; k < 64; k++) {
    const o = [(k & 3) - 1, ((k >> 2) & 3) - 1, (k >> 4) - 1];
    (o.every((v) => v === 0 || v === 1) ? inner : outer).push(o);
  }
  const h = 0.5 / n;
  const rho = (h * SQRT3) / 2;
  const dist = (f, vs) => Math.min(...vs.map((v) => Math.hypot(f[0] - v[0], f[1] - v[1], f[2] - v[2])));
  let rStar = Infinity;
  let at = null;
  for (let i = 0; i <= n; i++) {
    for (let k = 0; k <= n; k++) {
      for (let l = 0; l <= n; l++) {
        const f = [0.5 + i * h, 0.5 + k * h, 0.5 + l * h];
        const gap = dist(f, outer) - dist(f, inner);
        if (gap < rStar) {
          rStar = gap;
          at = f;
        }
      }
    }
  }
  // the real hash, at full lump size: the eight corners against all 64
  const rand = rng(13);
  let hashDiff = 0;
  for (let s = 0; s < 100000; s++) {
    const p = [0, 1, 2].map(() => (rand() * 2 - 1) * 100);
    const i0 = p.map(Math.floor);
    let d = Infinity;
    for (const o of [...inner, ...outer]) {
      const c = [i0[0] + o[0], i0[1] + o[1], i0[2] + o[2]];
      const r = (0.5 * (hash3(c[0], c[1], c[2])[0] >>> 8)) / 16777216;
      d = Math.min(d, Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) - r);
    }
    hashDiff = Math.max(hashDiff, rockBase(p, 1) - d);
  }
  return { rStar, rStarRigorous: rStar - 2 * rho, at, errorAt: (R) => Math.max(0, R - rStar), hashDiff };
}
