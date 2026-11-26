/**
 * The exact worst-case slope L₀ of each lattice basis, over every hash outcome, without the
 * basis's scale factor.
 *
 * At a point x the gradient is Σₖ Aₖ(x) cₖ, linear in each corner's data cₖ, so its largest
 * norm over the data is L(x) = max over unit u of Σₖ max over cₖ of uᵀAₖcₖ (the dual norm of
 * Aₖᵀu over the data set): a support function of a polytope. Sampling u on a grid of covering
 * angle θ gives max_grid ≥ L(x)·cos θ, so L(x) ≤ max_grid / cos θ.
 *
 * A branch-and-bound covers the cell with boxes. In a box with centre c and half-diagonal ρ,
 * Taylor's theorem on the gradient field gives, for every data,
 *   ∇n(c + δ) = (A(c) + Σₘ δₘ ∂ₘA(c))·data + R,   ‖R‖ ≤ ½ρ²·M3,
 * where M3 bounds the third derivative over all points and data. The data-max of the linear
 * part is convex in δ, so over the box it is largest at a corner: the box's bound is the
 * largest corner value plus ½ρ²·M3. Boxes whose bound is within `tol` of the best achieved
 * norm are dropped, the others split. It returns:
 *   - lb: a gradient norm that some data achieves at some point (alternating maximization)
 *   - ub: a rigorous upper bound over every point and every data
 */

/** sup |u⁽ᵐ⁾| of the quintic fade u = 6f⁵ − 15f⁴ + 10f³ on [0, 1], m = 0..3. */
const FADE_SUP = [1, 1.875, 10 / Math.sqrt(3), 60];

/** Directions on the faces +x, +y, +z of a cube (enough, since g(u) = g(−u)). */
function directions(n) {
  const dirs = [];
  for (let face = 0; face < 3; face++) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const v = [0, 0, 0];
        v[face] = 1;
        v[(face + 1) % 3] = (2 * i + 1) / n - 1;
        v[(face + 2) % 3] = (2 * j + 1) / n - 1;
        const l = Math.hypot(...v);
        dirs.push([v[0] / l, v[1] / l, v[2] / l]);
      }
    }
  }
  // a point on a face is within √2/n of a square's centre, and the face is at distance 1
  return { dirs, cos: Math.cos(Math.SQRT2 / n) };
}

const COARSE = directions(8);
const FINE = directions(32);

/** Σ over the 27 ordered index triples of an entry bound, as a Frobenius norm. */
function frobenius3(entry) {
  let s = 0;
  for (let t = 0; t < 27; t++) {
    const a = [0, 0, 0];
    const idx = [t % 3, Math.trunc(t / 3) % 3, Math.trunc(t / 9)];
    for (const i of idx) {
      a[i]++;
    }
    s += entry(a, idx) ** 2;
  }
  return Math.sqrt(s);
}

/** Σ over the eight corners of |∂^α w| for counts α, through the partition of unity per axis. */
const cornerSum = (a) => a.reduce((p, m) => p * (m === 0 ? 1 : 2 * FADE_SUP[m]), 1);

/** The data's dual norm of v (length m): what max over the data of v·c is. */
const DUAL = {
  // gradient noise: c in the cube [-1,1]³
  l1: (v) => Math.abs(v[0]) + Math.abs(v[1]) + Math.abs(v[2]),
  // value noise: c in [-1,1]
  abs: (v) => Math.abs(v[0]),
  // simplex: c one of the 12 edge vectors, so the two largest |vᵢ|
  top2: (v) => {
    const a = Math.abs(v[0]);
    const b = Math.abs(v[1]);
    const c = Math.abs(v[2]);
    return a + b + c - Math.min(a, b, c);
  },
};

/** The data c that attains DUAL(v). */
const ARGDUAL = {
  l1: (v) => v.map((x) => Math.sign(x) || 1),
  abs: (v) => [Math.sign(v[0]) || 1],
  top2: (v) => {
    const drop = [0, 1, 2].reduce((m, i) => (Math.abs(v[i]) < Math.abs(v[m]) ? i : m), 0);
    return v.map((x, i) => (i === drop ? 0 : Math.sign(x) || 1));
  },
};

/** Per corner of the cell: w, ∇w and ∇²w of the trilinear fade weight, and f − corner. */
function fadeCorners(f) {
  const u = f.map((t) => t * t * t * (t * (t * 6 - 15) + 10));
  const du = f.map((t) => 30 * t * t * (t * (t - 2) + 1));
  const ddu = f.map((t) => 60 * t * (t - 1) * (2 * t - 1));
  const out = [];
  for (let k = 0; k < 8; k++) {
    const o = [k & 1, (k >> 1) & 1, k >> 2];
    const W = o.map((oi, i) => (oi ? u[i] : 1 - u[i]));
    const dW = o.map((oi, i) => (oi ? du[i] : -du[i]));
    const ddW = o.map((oi, i) => (oi ? ddu[i] : -ddu[i]));
    const hw = [0, 1, 2].map((j) =>
      [0, 1, 2].map((l) => {
        const p = W.slice();
        if (j === l) {
          p[j] = ddW[j];
        } else {
          p[j] = dW[j];
          p[l] = dW[l];
        }
        return p[0] * p[1] * p[2];
      })
    );
    out.push({
      w: W[0] * W[1] * W[2],
      gw: [dW[0] * W[1] * W[2], W[0] * dW[1] * W[2], W[0] * W[1] * dW[2]],
      hw,
      d: [f[0] - o[0], f[1] - o[1], f[2] - o[2]],
    });
  }
  return out;
}

/**
 * Gradient (data: a vector in [-1,1]³) or value (data: a number in [-1,1]) noise. The cell's
 * reflections and permutations leave 0 ≤ x ≤ y ≤ z ≤ ½.
 */
function latticeModel(kind) {
  const grad = kind === "gradient";
  // ∂³(wφ) = ∂³w·φ + Σ ∂²w·∂φ, with |φ| ≤ ‖f − o‖₁ ≤ 3 and |∂φ| ≤ 1 for gradient noise
  const M3 = frobenius3((a, idx) => {
    if (!grad) {
      return cornerSum(a);
    }
    let e = 3 * cornerSum(a);
    for (const i of idx) {
      const b = a.slice();
      b[i]--;
      e += cornerSum(b);
    }
    return e;
  });
  return {
    name: kind,
    m: grad ? 3 : 1,
    dual: grad ? "l1" : "abs",
    lo: [0, 0, 0],
    size: 0.5,
    intersects: (lo, hi) => lo[0] <= hi[1] && lo[1] <= hi[2],
    inside: () => true,
    toX: (c) => c,
    // the cell centre and the centres of a face and an edge, where maxima sit on the boundary
    seeds: [[0.5, 0.5, 0.5], [0, 0.5, 0.5], [0, 0, 0.5]],
    M3,
    // A[j][i] = ∂ⱼ of the gradient's coefficient of cᵢ; dA[m] its derivative along m
    mats(f) {
      return fadeCorners(f).map(({ w, gw, hw, d }) => {
        if (!grad) {
          return { A: [[gw[0]], [gw[1]], [gw[2]]], dA: [0, 1, 2].map((m) => [[hw[0][m]], [hw[1][m]], [hw[2][m]]]) };
        }
        const A = [0, 1, 2].map((j) => [0, 1, 2].map((i) => gw[j] * d[i] + (i === j ? w : 0)));
        const dA = [0, 1, 2].map((m) =>
          [0, 1, 2].map((j) => [0, 1, 2].map((i) => hw[j][m] * d[i] + (i === m ? gw[j] : 0) + (i === j ? gw[m] : 0)))
        );
        return { A, dA };
      });
    },
  };
}

/** The skewed tetrahedron's corners, as nb_simplex_frame orders them for x ≥ y ≥ z. */
export const SIMPLEX_OFFS = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [1, 1, 1],
];

/** Unskews a point of the skewed cell to x0, as nb_simplex_frame does. */
export const unskew = (p) => {
  const s = (p[0] + p[1] + p[2]) / 6;
  return [p[0] - s, p[1] - s, p[2] - s];
};

/**
 * Simplex noise in the skewed cell's tetrahedron x ≥ y ≥ z (the others are its permutations,
 * which keep the edge vectors). Unskewing has norm 1, so a box's ρ carries over.
 */
function simplexModel() {
  // per corner, with r = |x| and t = ½ − r²: ‖∂²(t⁴)‖ ≤ 48t²r² + 8t³, ‖∂³(t⁴)‖ ≤ 192tr³ + 144t²r
  let b3 = 0;
  for (let i = 0; i <= 100000; i++) {
    const t = (0.5 * i) / 100000;
    const r = Math.sqrt(0.5 - t);
    const D2 = 48 * t * t * r * r + 8 * t ** 3;
    const D3 = 192 * t * r ** 3 + 144 * t * t * r;
    b3 = Math.max(b3, D3 * Math.SQRT2 * r + 3 * D2 * Math.SQRT2);
  }
  return {
    name: "simplex",
    m: 3,
    dual: "top2",
    lo: [0, 0, 0],
    size: 1,
    intersects: (lo, hi) => lo[1] <= hi[0] && lo[2] <= hi[1],
    inside: (p) => p[0] >= p[1] && p[1] >= p[2],
    toX: unskew,
    seeds: [],
    // 1.01 covers the sampling of t
    M3: 4 * b3 * 1.01,
    // A = t⁴I − 8t³xxᵀ; ∂ₘA[j][i] = −8t³(xₘδᵢⱼ + xⱼδᵢₘ + xᵢδⱼₘ) + 48t²xᵢxⱼxₘ
    mats(x0) {
      return SIMPLEX_OFFS.map((off, k) => {
        const x = [x0[0] - off[0] + k / 6, x0[1] - off[1] + k / 6, x0[2] - off[2] + k / 6];
        const t = Math.max(0.5 - (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]), 0);
        const t2 = t * t;
        const t3 = t2 * t;
        const A = [0, 1, 2].map((j) => [0, 1, 2].map((i) => (i === j ? t2 * t2 : 0) - 8 * t3 * x[i] * x[j]));
        const dA = [0, 1, 2].map((m) =>
          [0, 1, 2].map((j) =>
            [0, 1, 2].map(
              (i) => -8 * t3 * ((i === j ? x[m] : 0) + (i === m ? x[j] : 0) + (j === m ? x[i] : 0)) + 48 * t2 * x[i] * x[j] * x[m]
            )
          )
        );
        return { A, dA };
      });
    },
  };
}

export const MODELS = { gradient: latticeModel("gradient"), value: latticeModel("value"), simplex: simplexModel() };

/** Per corner, the flattened 3×m matrix A + Σ δₘ dAₘ. */
function linearized(mats, delta, m) {
  return mats.map(({ A, dA }) => {
    const out = new Float64Array(3 * m);
    for (let j = 0; j < 3; j++) {
      for (let i = 0; i < m; i++) {
        out[j * m + i] = A[j][i] + delta[0] * dA[0][j][i] + delta[1] * dA[1][j][i] + delta[2] * dA[2][j][i];
      }
    }
    return out;
  });
}

/** Σₖ dual(Aₖᵀu), and the grid's upper bound on its max over unit u. */
function gridMax(model, flat, set) {
  const dual = DUAL[model.dual];
  const m = model.m;
  const v = [0, 0, 0];
  let best = 0;
  let arg = set.dirs[0];
  for (const u of set.dirs) {
    let s = 0;
    for (const A of flat) {
      for (let i = 0; i < m; i++) {
        v[i] = A[i] * u[0] + A[m + i] * u[1] + A[2 * m + i] * u[2];
      }
      s += dual(v);
    }
    if (s > best) {
      best = s;
      arg = u;
    }
  }
  return { ub: best / set.cos, u: arg };
}

/** Alternating maximization from u: a gradient norm that some data achieves. */
function climb(model, flat, u) {
  const m = model.m;
  let best = 0;
  for (let it = 0; it < 30; it++) {
    const v = [0, 0, 0];
    for (const A of flat) {
      const at = [0, 1, 2].slice(0, m).map((i) => A[i] * u[0] + A[m + i] * u[1] + A[2 * m + i] * u[2]);
      const c = ARGDUAL[model.dual](at);
      for (let j = 0; j < 3; j++) {
        for (let i = 0; i < m; i++) {
          v[j] += A[j * m + i] * c[i];
        }
      }
    }
    const n = Math.hypot(...v);
    if (n <= best * (1 + 1e-12)) {
      break;
    }
    best = n;
    u = [v[0] / n, v[1] / n, v[2] / n];
  }
  return best;
}

/** The branch-and-bound described at the top of the file. */
export function exactL0(model, { tol = 0.003, start = 8, maxDepth = 8 } = {}) {
  let best = 0;
  let bestX = null;
  let unresolved = 0;
  let evaluated = 0;
  const h0 = model.size / start;
  let boxes = [];
  for (let i = 0; i < start ** 3; i++) {
    const c = [i % start, Math.trunc(i / start) % start, Math.trunc(i / start ** 2)];
    boxes.push([model.lo[0] + c[0] * h0, model.lo[1] + c[1] * h0, model.lo[2] + c[2] * h0, h0]);
  }
  const zero = [0, 0, 0];
  for (const xs of model.seeds) {
    const flat = linearized(model.mats(xs), zero, model.m);
    const lb = climb(model, flat, gridMax(model, flat, FINE).u);
    if (lb > best) {
      best = lb;
      bestX = xs;
    }
  }
  for (let depth = 0; boxes.length > 0; depth++) {
    const live = [];
    for (const b of boxes) {
      if (!model.intersects(b, [b[0] + b[3], b[1] + b[3], b[2] + b[3]])) {
        continue;
      }
      const c = [b[0] + b[3] / 2, b[1] + b[3] / 2, b[2] + b[3] / 2];
      const xc = model.toX(c);
      const mats = model.mats(xc);
      evaluated++;
      if (model.inside(c)) {
        const flat = linearized(mats, zero, model.m);
        const lb = climb(model, flat, gridMax(model, flat, COARSE).u);
        if (lb > best) {
          best = lb;
          bestX = xc;
        }
      }
      live.push({ b, xc, mats });
    }
    const next = [];
    for (const { b, xc, mats } of live) {
      const rho = (b[3] * Math.sqrt(3)) / 2;
      const rem = 0.5 * rho * rho * model.M3;
      const corners = [];
      for (let k = 0; k < 8; k++) {
        const y = model.toX([b[0] + (k & 1) * b[3], b[1] + ((k >> 1) & 1) * b[3], b[2] + (k >> 2) * b[3]]);
        corners.push(linearized(mats, [y[0] - xc[0], y[1] - xc[1], y[2] - xc[2]], model.m));
      }
      const bound = (set) => Math.max(...corners.map((flat) => gridMax(model, flat, set).ub)) + rem;
      if (bound(COARSE) <= best * (1 + tol)) {
        continue;
      }
      const fine = bound(FINE);
      if (fine <= best * (1 + tol)) {
        continue;
      }
      if (depth >= maxDepth) {
        unresolved = Math.max(unresolved, fine);
        continue;
      }
      const h = b[3] / 2;
      for (let k = 0; k < 8; k++) {
        next.push([b[0] + (k & 1) * h, b[1] + ((k >> 1) & 1) * h, b[2] + (k >> 2) * h, h]);
      }
    }
    if (process.env.NB_DEBUG) {
      console.log(`  ${model.name} depth ${depth}: ${live.length} boxes, ${next.length} split, best ${best}`);
    }
    boxes = next;
  }
  return { lb: best, ub: Math.max(best * (1 + tol), unresolved), x: bestX, evaluated, M3: model.M3 };
}
