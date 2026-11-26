/**
 * The inputs tools/noise_check.mjs sends to the GPU. Each item is three vec4f: the point, then
 * the scalar settings (in the order a subject lists them), then a vector setting. A case is
 * memoized by its arguments, and its random numbers are seeded from them, so subjects that ask
 * for the same case share one upload and get the same points.
 */

/** Floats per item: three vec4f. */
export const ITEM_FLOATS = 12;

/** A small LCG, seeded per case. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

const f32 = Math.fround;
const dist = (a, b) => Math.hypot(f32(a[0]) - f32(b[0]), f32(a[1]) - f32(b[1]), f32(a[2]) - f32(b[2]));

/** Packs points and settings into items. `settings` is a list of numbers, then optionally one vec3. */
function pack(rows) {
  const data = new Float32Array(rows.length * ITEM_FLOATS);
  rows.forEach(([p, settings], i) => {
    const scalars = settings.filter((s) => typeof s === "number");
    const vec = settings.find((s) => Array.isArray(s)) ?? [0, 0, 0];
    data.set([p[0], p[1], p[2], 0, ...scalars, ...new Array(4 - scalars.length).fill(0), vec[0], vec[1], vec[2], 0], i * ITEM_FLOATS);
  });
  return data;
}

const registry = new Map();

/** Returns the case for these arguments, building it the first time. */
function memo(kind, args, build) {
  const key = JSON.stringify([kind, args], (_, v) => (typeof v === "number" && !Number.isFinite(v) ? String(v) : v));
  if (!registry.has(key)) {
    const c = build(rng(hashString(key)));
    registry.set(key, { id: registry.size, kind, args, ...c, items: pack(c.rows), count: c.rows.length });
    delete registry.get(key).rows;
  }
  return registry.get(key);
}

const point = (rand, r) => [0, 1, 2].map(() => (rand() * 2 - 1) * r);
const unit = (rand) => {
  for (;;) {
    const v = point(rand, 1);
    const l = Math.hypot(...v);
    if (l > 0.1 && l < 1) {
      return v.map((x) => x / l);
    }
  }
};

/** Random points within `radius` of the origin along each axis. */
export const distribution = (settings, n, radius = 50) =>
  memo("distribution", [settings, n, radius], (rand) => ({ rows: Array.from({ length: n }, () => [point(rand, radius), settings]) }));

/*
 * A point on a face where the noise's lattice changes, and the direction across it, in noise
 * space q = p + offset. "integer": the planes q_i = k. "half": q_i = k + 0.5 (the wavelet
 * B-spline's). "simplex": the skewed cell faces, and the faces between a cell's six simplices.
 */
function facePoint(rand, planes) {
  const q = point(rand, 50);
  const a = Math.floor(rand() * 3) % 3;
  const e = [0, 0, 0];
  e[a] = 1;
  if (planes === "integer" || planes === "half") {
    const shift = planes === "half" ? 0.5 : 0;
    q[a] = Math.round(q[a] - shift) + shift;
    return { q, dir: e };
  }
  if (rand() < 0.5) {
    // q_a + (q_x + q_y + q_z) / 3 = k; moving along e_a changes it by 4/3 per unit
    const s = q[a] + (q[0] + q[1] + q[2]) / 3;
    q[a] += ((Math.round(s) - s) * 3) / 4;
    return { q, dir: e };
  }
  // x0_a = x0_b inside one cell: moving along e_a - e_b keeps the cell and changes x0_a - x0_b by 2
  const b = (a + 1 + Math.floor(rand() * 2)) % 3;
  const S = (q[0] + q[1] + q[2]) / 3;
  const cell = q.map((x) => Math.floor(x + S));
  const x0 = q.map((x, i) => x - cell[i] + (cell[0] + cell[1] + cell[2]) / 6);
  const t = -(x0[a] - x0[b]) / 2;
  const moved = [...q];
  moved[a] += t;
  moved[b] -= t;
  const S2 = (moved[0] + moved[1] + moved[2]) / 3;
  if (moved.some((x, i) => Math.floor(x + S2) !== cell[i])) {
    return facePoint(rand, planes);
  }
  const d = [0, 0, 0];
  d[a] = Math.SQRT1_2;
  d[b] = -Math.SQRT1_2;
  return { q: moved, dir: d };
}

/** The gap between neighbouring points of a continuity triple, in noise space. */
export const DELTA = 1e-3;

/**
 * Triples of points across lattice faces, at -δ/2, δ/2 and 3δ/2: the first pair crosses the
 * face, the second doesn't. `offset` is the first octave's, so q = p + offset. `meta` holds each
 * pair's distance as the GPU sees it.
 */
export const continuity = (settings, planes, offset, n) =>
  memo("continuity", [settings, planes, offset, n], (rand) => {
    const rows = [];
    const sep = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      const { q, dir } = facePoint(rand, planes);
      const ps = [-0.5, 0.5, 1.5].map((s) => q.map((x, k) => x + s * DELTA * dir[k] - offset[k]));
      sep[2 * i] = dist(ps[0], ps[1]);
      sep[2 * i + 1] = dist(ps[1], ps[2]);
      rows.push(...ps.map((p) => [p, settings]));
    }
    return { rows, sep };
  });

/**
 * Seven points per sample: p, then p ± h along x, y and z. `meta` holds each axis's distance
 * between the ± points as the GPU sees it.
 */
export const stencil = (settings, n, h, radius = 4) =>
  memo("stencil", [settings, n, h, radius], (rand) => {
    const rows = [];
    const span = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const p = point(rand, radius);
      rows.push([p, settings]);
      for (let a = 0; a < 3; a++) {
        const plus = [...p];
        const minus = [...p];
        plus[a] += h;
        minus[a] -= h;
        rows.push([plus, settings], [minus, settings]);
        span[3 * i + a] = f32(plus[a]) - f32(minus[a]);
      }
    }
    return { rows, span };
  });

/** Pairs p ± h·u along a random unit u, with each pair's distance as the GPU sees it. */
export const secants = (settings, n, h, radius = 50) =>
  memo("secants", [settings, n, h, radius], (rand) => {
    const rows = [];
    const sep = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const p = point(rand, radius);
      const u = unit(rand);
      const a = p.map((x, k) => x + h * u[k]);
      const b = p.map((x, k) => x - h * u[k]);
      sep[i] = dist(a, b);
      rows.push([a, settings], [b, settings]);
    }
    return { rows, sep };
  });

/** Out-of-range values of each setting, by name. */
const BAD = {
  detail: [-3, 0, 0.5, 100, 1e30, Infinity, -Infinity],
  roughness: [-1, -0.99, 0, 1, 2, 1e10, Infinity, -Infinity],
  lacunarity: [-5, 0, 1, 1e6, 1e30, Infinity, -Infinity],
  erosion: [-1, 0, 16, 1e6, 1e30, Infinity, -Infinity],
  randomness: [-1, 0, 1, 2, 1e30, Infinity, -Infinity],
  impulses: [-1, 0, 0.5, 1, 16, 100, 1e30, Infinity, -Infinity],
  frequency: [-1, 0, 16, 1e6, 1e30, Infinity, -Infinity],
  bandwidth: [-1, 0, 0.05, 4, 1e30, Infinity, -Infinity],
  direction: [
    [0, 0, 0],
    [1e-7, 0, 0],
    [1, 0, 0],
    [1e30, -1e30, 1e30],
    [3e38, 3e38, 3e38],
    [Infinity, 0, 0],
    [-Infinity, Infinity, 1],
  ],
};
const BAD_COORDS = [1e9, -1e9, 1e30, -1e30, 3e38, Infinity, -Infinity];

/**
 * Huge and infinite points, at the defaults and at `heavy` settings; then each setting's bad
 * values, at a plain point and a huge one, with the other settings at both.
 */
export const outOfRange = (names, defaults, heavy) =>
  memo("outOfRange", [names, defaults, heavy], () => {
    const rows = [];
    const P = [0.3, 0.7, -1.1];
    for (const x of BAD_COORDS) {
      for (const p of [
        [x, x, x],
        [x, 0.3, 0.2],
        [x, -x, 1],
      ]) {
        rows.push([p, defaults], [p, heavy]);
      }
    }
    names.forEach((name, i) => {
      for (const bad of BAD[name]) {
        for (const base of [defaults, heavy]) {
          const s = [...base];
          s[i] = bad;
          rows.push([P, s], [[1e30, 1, 1], s]);
        }
      }
    });
    return { rows };
  });

/** Every case built so far, for the upload. */
export const allCases = () => [...registry.values()];
