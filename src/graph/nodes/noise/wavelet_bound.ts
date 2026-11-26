import { WAVELET_N, WAVELET_SCALE, waveletTile } from "./wavelet.js";

/*
 * Slope bounds of the wavelet noise's basis. The tile is fixed data, so the bound can be its
 * field's own largest gradient, found by a rigorous search, rather than a worst case over every
 * possible tile (plan 0009, "Base bounds").
 */

const mod = (x: number, n: number) => ((x % n) + n) % n;

/**
 * The coarse bound: sqrt(Σ over axes of max |Δ_axis c|²), with the tile's wrap-around
 * differences, unscaled. Along an axis, a quadratic B-spline's derivative is a convex combination
 * of differences of neighbouring coefficients, so its own factor is 1. 13.730 for the default
 * tile; kept to check that waveletGradientBound is smaller.
 */
export function waveletDifferenceBound(t: Float32Array = waveletTile(), n = WAVELET_N): number {
  let sum = 0;
  for (let axis = 0; axis < 3; axis++) {
    let m = 0;
    for (let z = 0; z < n; z++) {
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const p = [x, y, z];
          p[axis] = mod(p[axis] + 1, n);
          m = Math.max(m, Math.abs(t[p[0] + n * (p[1] + n * p[2])] - t[x + n * (y + n * z)]));
        }
      }
    }
    sum += m * m;
  }
  return Math.sqrt(sum);
}

/** The result of waveletGradientBound, unscaled. */
export interface WaveletGradientBound {
  /** The largest |∇f| found at a point: a lower bound on the true maximum. */
  sampled: number;
  /** A rigorous upper bound on |∇f| over the whole tile. */
  bound: number;
  /** How many boxes the search looked at. */
  boxes: number;
}

/** Sample positions per axis: |∇f|² has degree 4 along each axis in a cell, so 5 fix it. */
const S = [0, 0.25, 0.5, 0.75, 1];

/** The inverse of the matrix taking degree-4 Bernstein coefficients to values at S. */
const BERN_INV = (() => {
  const binom = [1, 4, 6, 4, 1];
  const a = S.map((s, i) => [...binom.map((b, j) => b * s ** j * (1 - s) ** (4 - j)), ...S.map((_, k) => (k === i ? 1 : 0))]);
  for (let c = 0; c < 5; c++) {
    let p = c;
    for (let r = c + 1; r < 5; r++) {
      p = Math.abs(a[r][c]) > Math.abs(a[p][c]) ? r : p;
    }
    [a[c], a[p]] = [a[p], a[c]];
    const d = a[c][c];
    a[c] = a[c].map((x) => x / d);
    for (let r = 0; r < 5; r++) {
      if (r !== c) {
        const f = a[r][c];
        a[r] = a[r].map((x, j) => x - f * a[c][j]);
      }
    }
  }
  return a.map((row) => row.slice(5));
})();

const STRIDES = [1, 5, 25];

/** The 25 starting indices of the lines of a 5³ array along each axis. */
const LINES = STRIDES.map((stride) => {
  const out: number[] = [];
  for (let i = 0; i < 125; i++) {
    if (Math.floor(i / stride) % 5 === 0) {
      out.push(i);
    }
  }
  return out;
});

/** Applies a 5×5 matrix along one axis of a 5³ array, in place. */
function applyAxis(v: Float64Array, m: number[][], axis: number): void {
  const st = STRIDES[axis];
  const line = new Float64Array(5);
  for (const base of LINES[axis]) {
    for (let i = 0; i < 5; i++) {
      line[i] = v[base + i * st];
    }
    for (let i = 0; i < 5; i++) {
      v[base + i * st] = m[i][0] * line[0] + m[i][1] * line[1] + m[i][2] * line[2] + m[i][3] * line[3] + m[i][4] * line[4];
    }
  }
}

/** Splits Bernstein coefficients in half along an axis (de Casteljau at 0.5). */
function split(v: Float64Array, axis: number): [Float64Array, Float64Array] {
  const st = STRIDES[axis];
  const lo = new Float64Array(125);
  const hi = new Float64Array(125);
  const c = new Float64Array(5);
  for (const base of LINES[axis]) {
    for (let i = 0; i < 5; i++) {
      c[i] = v[base + i * st];
    }
    for (let level = 0; level < 5; level++) {
      lo[base + level * st] = c[0];
      hi[base + (4 - level) * st] = c[4 - level];
      for (let i = 0; i < 4 - level; i++) {
        c[i] = 0.5 * (c[i] + c[i + 1]);
      }
    }
  }
  return [lo, hi];
}

/** The corners of a 5³ array, whose Bernstein coefficients are exact values. */
const CORNERS = [0, 4, 20, 24, 100, 104, 120, 124];

/** Scratch for cellGradients. */
const A = new Float64Array(45);
const B = new Float64Array(45);
const AA = new Float64Array(75);
const AD = new Float64Array(75);
const BA = new Float64Array(75);

/**
 * |∇f|² at the 5³ points S of one cell, into `out`, indexed x + 5(y + 5z). A cell is the unit
 * cube around an integer `mid`, where f = Σ w_x w_y w_z c over its 3³ coefficients C, with
 * w = ((1-s)²/2, 1 - w₀ - w₂, s²/2) and s ∈ [0, 1]. The sum is contracted one axis at a time.
 */
function cellGradients(C: Float64Array, out: Float64Array, w: Float64Array, dw: Float64Array): void {
  for (let sx = 0; sx < 5; sx++) {
    for (let bc = 0; bc < 9; bc++) {
      const c0 = C[3 * bc];
      const c1 = C[3 * bc + 1];
      const c2 = C[3 * bc + 2];
      A[sx * 9 + bc] = w[3 * sx] * c0 + w[3 * sx + 1] * c1 + w[3 * sx + 2] * c2;
      B[sx * 9 + bc] = dw[3 * sx] * c0 + dw[3 * sx + 1] * c1 + dw[3 * sx + 2] * c2;
    }
  }
  for (let sx = 0; sx < 5; sx++) {
    for (let sy = 0; sy < 5; sy++) {
      for (let c = 0; c < 3; c++) {
        let aa = 0;
        let ad = 0;
        let ba = 0;
        for (let b = 0; b < 3; b++) {
          const a = A[sx * 9 + b + 3 * c];
          aa += w[3 * sy + b] * a;
          ad += dw[3 * sy + b] * a;
          ba += w[3 * sy + b] * B[sx * 9 + b + 3 * c];
        }
        const o = (sx + 5 * sy) * 3 + c;
        AA[o] = aa;
        AD[o] = ad;
        BA[o] = ba;
      }
    }
  }
  for (let sxy = 0; sxy < 25; sxy++) {
    for (let sz = 0; sz < 5; sz++) {
      let gx = 0;
      let gy = 0;
      let gz = 0;
      for (let c = 0; c < 3; c++) {
        gx += w[3 * sz + c] * BA[sxy * 3 + c];
        gy += w[3 * sz + c] * AD[sxy * 3 + c];
        gz += dw[3 * sz + c] * AA[sxy * 3 + c];
      }
      out[sxy + 25 * sz] = gx * gx + gy * gy + gz * gz;
    }
  }
}

/**
 * The largest |∇f| of the tile's B-spline field f, unscaled, rigorously, to within `tol`.
 *
 * In a cell, |∇f|² is a polynomial of degree 4 along each axis. Its values at 5³ points give its
 * Bernstein coefficients, and by the convex hull property the largest coefficient bounds it over
 * the cell. A box whose bound is within (1 + tol)² of the largest value found so far is done; any
 * other is split in eight by de Casteljau, which tightens the bound quadratically. The corner
 * coefficients are exact values, so they raise the lower bound as the search goes. `bound` is
 * the largest coefficient of every box the search finished, so no point exceeds it.
 */
export function waveletGradientBound(t: Float32Array = waveletTile(), tol = 0.01, n = WAVELET_N): WaveletGradientBound {
  const w = new Float64Array(15);
  const dw = new Float64Array(15);
  S.forEach((s, i) => {
    const w0 = 0.5 * (1 - s) * (1 - s);
    const w2 = 0.5 * s * s;
    w.set([w0, 1 - w0 - w2, w2], 3 * i);
    dw.set([s - 1, 1 - 2 * s, s], 3 * i);
  });
  const C = new Float64Array(27);
  const gather = (cell: number) => {
    const cx = cell % n;
    const cy = Math.floor(cell / n) % n;
    const cz = Math.floor(cell / (n * n));
    for (let i = 0; i < 27; i++) {
      const x = mod(cx + (i % 3) - 1, n);
      const y = mod(cy + (Math.floor(i / 3) % 3) - 1, n);
      const z = mod(cz + Math.floor(i / 9) - 1, n);
      C[i] = t[x + n * (y + n * z)];
    }
  };
  const cells = n * n * n;

  // first the values alone, for a lower bound to prune against
  let low = 0;
  const V = new Float64Array(125);
  for (let cell = 0; cell < cells; cell++) {
    gather(cell);
    cellGradients(C, V, w, dw);
    for (let i = 0; i < 125; i++) {
      low = Math.max(low, V[i]);
    }
  }

  let high = 0;
  let boxes = 0;
  for (let cell = 0; cell < cells; cell++) {
    gather(cell);
    const root = new Float64Array(125);
    cellGradients(C, root, w, dw);
    for (let axis = 0; axis < 3; axis++) {
      applyAxis(root, BERN_INV, axis);
    }
    const stack: { v: Float64Array; depth: number }[] = [{ v: root, depth: 0 }];
    while (stack.length > 0) {
      const { v, depth } = stack.pop()!;
      boxes++;
      let top = -Infinity;
      for (let i = 0; i < 125; i++) {
        top = Math.max(top, v[i]);
      }
      for (const c of CORNERS) {
        low = Math.max(low, v[c]);
      }
      if (top <= low * (1 + tol) ** 2 || depth >= 12) {
        high = Math.max(high, top);
        continue;
      }
      for (const a of split(v, 0)) {
        for (const b of split(a, 1)) {
          for (const c of split(b, 2)) {
            stack.push({ v: c, depth: depth + 1 });
          }
        }
      }
    }
  }
  return { sampled: Math.sqrt(low), bound: Math.sqrt(high), boxes };
}

/**
 * The default tile's largest |∇f|, unscaled: waveletGradientBound's bound with tol = 1e-4,
 * 5.0361, rounded up. The search's best point reaches 5.0357, so the margin is 0.0004 before
 * rounding. It's a constant because the search takes about 150 ms; tests/wavelet.test.ts reruns
 * it, so a new seed or generator fails the test until this is updated. The coarse
 * waveletDifferenceBound is 13.730.
 */
export const WAVELET_GRADIENT_BOUND = 5.037;

/**
 * The basis's slope bound in noise space: WAVELET_GRADIENT_BOUND times WAVELET_SCALE, 3.526.
 * The steepest of 200k random samples is 3.10, 0.88 of it.
 */
export const waveletSlopeBound = (): number => WAVELET_SCALE * WAVELET_GRADIENT_BOUND;
