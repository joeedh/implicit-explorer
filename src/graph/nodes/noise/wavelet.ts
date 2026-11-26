import { registerBasis, type LatticeBasis } from "./lattice.js";

/*
 * Wavelet noise (Cook and DeRose, "Wavelet Noise", 2005): a periodic tile of random
 * coefficients with its coarse half taken out, so each octave holds one band of frequencies.
 * It's evaluated with a quadratic B-spline. The tile is bound as `wavelet_tile` (WAVELET_DECL in
 * codegen/prelude.ts), built here on the CPU for the renderer and the GPU tools alike.
 */

/** The tile's size along each axis. A power of two, so the WGSL can wrap with a mask. */
export const WAVELET_N = 32;

/** The tile's size in bytes: WAVELET_N³ f32s. */
export const WAVELET_BYTES = WAVELET_N ** 3 * 4;

/** The tile's seed. Changing it changes every saved scene that uses wavelet noise. */
const SEED = 0x5eed_0009;

/** The analysis filter of the quadratic B-spline, from the paper, centred between taps 15 and 16. */
const A_COEFFS = [
  0.000334, -0.001528, 0.00041, 0.003545, -0.000938, -0.008233, 0.002172, 0.01912, -0.00504, -0.044412, 0.011655,
  0.103311, -0.025936, -0.24378, 0.033979, 0.65534, 0.65534, 0.033979, -0.24378, -0.025936, 0.103311, 0.011655,
  -0.044412, -0.00504, 0.01912, 0.002172, -0.008233, -0.000938, 0.003546, 0.00041, -0.001528, 0.000334,
];
const A_RAD = 16;

/** The refinement filter of the quadratic B-spline, for taps -2..1. */
const P_COEFFS = [0.25, 0.75, 0.75, 0.25];

const mod = (x: number, n: number) => ((x % n) + n) % n;

/** Mulberry32: a small seeded generator, arithmetic only, so every JS engine gives the same tile. */
function uniform(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One row of n values at `stride` apart, downsampled to n/2 coefficients. */
function downsample(from: Float64Array, to: Float64Array, base: number, n: number, stride: number): void {
  for (let i = 0; i < n / 2; i++) {
    let s = 0;
    // the paper's loop runs to 2i + A_RAD inclusive, which reads past the filter's end
    for (let k = 2 * i - A_RAD; k < 2 * i + A_RAD; k++) {
      s += A_COEFFS[k - 2 * i + A_RAD] * from[base + mod(k, n) * stride];
    }
    to[base + i * stride] = s;
  }
}

/** The n/2 coefficients of a row, upsampled back to n values. */
function upsample(from: Float64Array, to: Float64Array, base: number, n: number, stride: number): void {
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = i >> 1; k <= (i >> 1) + 1; k++) {
      s += P_COEFFS[i - 2 * k + 2] * from[base + mod(k, n / 2) * stride];
    }
    to[base + i * stride] = s;
  }
}

/**
 * Builds the tile, indexed x + n·(y + n·z). Deterministic for a seed: the random numbers are
 * Irwin-Hall sums, which need no transcendental functions whose last bit could differ.
 */
export function generateWaveletTile(seed = SEED, n = WAVELET_N): Float32Array<ArrayBuffer> {
  const size = n * n * n;
  const rand = uniform(seed);
  const noise = new Float64Array(size);
  for (let i = 0; i < size; i++) {
    noise[i] = (rand() + rand() + rand() + rand() - 2) * Math.sqrt(3);
  }

  // the coarse half: downsample and upsample along x, then y, then z
  const t1 = new Float64Array(size);
  const t2 = noise.slice();
  const strides = [1, n, n * n];
  for (const stride of strides) {
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        const [s1, s2] = strides.filter((s) => s !== stride);
        const base = a * s1 + b * s2;
        downsample(t2, t1, base, n, stride);
        upsample(t1, t2, base, n, stride);
      }
    }
  }

  // Take out the coarse half, then add a copy shifted by an odd offset, which evens out the
  // variance between even and odd points (the paper's last step).
  const offset = n / 2 + ((n / 2) % 2 === 0 ? 1 : 0);
  const fine = noise.map((v, i) => v - t2[i]);
  const out = new Float32Array(size);
  for (let z = 0; z < n; z++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const shifted = fine[mod(x + offset, n) + n * (mod(y + offset, n) + n * mod(z + offset, n))];
        out[x + n * (y + n * z)] = fine[x + n * (y + n * z)] + shifted;
      }
    }
  }
  return out;
}

let tile: Float32Array<ArrayBuffer> | undefined;

/** The tile every module binds, built once. */
export function waveletTile(): Float32Array<ArrayBuffer> {
  tile ??= generateWaveletTile();
  return tile;
}

/**
 * The scale from the tile's B-spline to about -1..1. Unscaled, the basis has a standard
 * deviation of 0.44; scaled, 0.31 like gradient noise's, with 99% of samples inside ±0.8 and
 * 99.95% inside ±1.02 (200k random points on the default tile).
 */
export const WAVELET_SCALE = 0.7;

const wgslFloat = (x: number) => (Number.isInteger(x) ? `${x}.0` : `${x}`);

/*
 * The 27 coefficients around a point, with the quadratic B-spline's weights (w0, w1, w2 for
 * offsets -1, 0, 1) and their derivatives along q. The mask wraps the tile, also for negative
 * and NaN-made indices, so a read never leaves it.
 */
const WAVELET_COMMON = `
fn nb_wavelet_c(c: vec3i) -> f32 {
  let w = c & vec3i(${WAVELET_N - 1});
  return wavelet_tile[u32(w.x + ${WAVELET_N} * (w.y + ${WAVELET_N} * w.z))];
}

fn nb_wavelet_pick(a: vec3f, b: vec3f, c: vec3f, o: vec3i) -> vec3f {
  return select(select(c, b, o == vec3i(0)), a, o == vec3i(-1));
}`;

const WAVELET_HEAD = `
  let mid = ceil(q - 0.5);
  let t = mid - (q - 0.5);
  let w0 = 0.5 * t * t;
  let w2 = 0.5 * (1.0 - t) * (1.0 - t);
  let w1 = 1.0 - w0 - w2;
  let m = vec3i(mid);`;

const OFFSET = "let o = vec3i(vec3u(k % 3u, (k / 3u) % 3u, k / 9u)) - vec3i(1);";

const waveletBasis: LatticeBasis = {
  wgsl: `
fn nb_wavelet(q: vec3f) -> f32 {${WAVELET_HEAD}
  var s = 0.0;
  for (var k = 0u; k < 27u; k++) {
    ${OFFSET}
    let w = nb_wavelet_pick(w0, w1, w2, o);
    s += w.x * w.y * w.z * nb_wavelet_c(m + o);
  }
  return ${wgslFloat(WAVELET_SCALE)} * s;
}`,
  gradWgsl: `
fn nb_wavelet_g(q: vec3f) -> NoiseSample {${WAVELET_HEAD}
  var s = 0.0;
  var g = vec3f(0.0);
  for (var k = 0u; k < 27u; k++) {
    ${OFFSET}
    let w = nb_wavelet_pick(w0, w1, w2, o);
    let dw = nb_wavelet_pick(-t, 2.0 * t - 1.0, 1.0 - t, o);
    let c = nb_wavelet_c(m + o);
    s += w.x * w.y * w.z * c;
    g += c * vec3f(dw.x * w.y * w.z, w.x * dw.y * w.z, w.x * w.y * dw.z);
  }
  return NoiseSample(${wgslFloat(WAVELET_SCALE)} * s, ${wgslFloat(WAVELET_SCALE)} * g);
}`,
  deps: (ctx) => ctx.helper("nb_wavelet_common", WAVELET_COMMON),
};

registerBasis("wavelet", waveletBasis);

/** The quadratic B-spline of the tile at a noise-space point, unscaled, on the CPU. */
export function waveletEval(t: Float32Array, q: readonly number[], n = WAVELET_N): number {
  const w: number[][] = [];
  const m: number[] = [];
  for (const x of q) {
    const mid = Math.ceil(x - 0.5);
    const s = mid - (x - 0.5);
    const w0 = 0.5 * s * s;
    const w2 = 0.5 * (1 - s) * (1 - s);
    w.push([w0, 1 - w0 - w2, w2]);
    m.push(mid);
  }
  let sum = 0;
  for (let k = 0; k < 27; k++) {
    const o = [k % 3, Math.floor(k / 3) % 3, Math.floor(k / 9)];
    const c = o.map((oi, i) => mod(m[i] + oi - 1, n));
    sum += w[0][o[0]] * w[1][o[1]] * w[2][o[2]] * t[c[0] + n * (c[1] + n * c[2])];
  }
  return sum;
}
