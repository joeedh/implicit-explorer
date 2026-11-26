/**
 * Plain-JS ports of the noise WGSL in src/graph/nodes/noise/ and Rock Detail, for
 * tools/noise_bounds.mjs. The constants that the WGSL interpolates (basis scales, the octave
 * offset, Worley's jitter, Rock Detail's matrix) are read from the sources, so the tool checks
 * what the app compiles. Everything is f64; the WGSL is f32.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const read = (...p) => fs.readFileSync(path.join(repoRoot, ...p), "utf8");

function grab(src, re, what) {
  const m = re.exec(src);
  if (!m) {
    throw new Error(`noise_bounds: can't find ${what} in the sources`);
  }
  return m[1];
}

const noiseDir = ["src", "graph", "nodes", "noise"];
const latticeSrc = read(...noiseDir, "lattice.ts");
const commonSrc = read(...noiseDir, "common.ts");
const cellsSrc = read(...noiseDir, "cells.ts");
const rockSrc = read("src", "graph", "nodes", "implicit", "rock.ts");

/** Each lattice basis's scale factor, as lattice.ts writes it. */
export const SCALE = {
  gradient: Number(grab(latticeSrc, /cornerBasis\("gradient", "([\d.]+)"\)/, "the gradient scale")),
  value: Number(grab(latticeSrc, /cornerBasis\("value", "([\d.]+)"\)/, "the value scale")),
  simplex: Number(grab(latticeSrc, /SIMPLEX_SCALE = "([\d.]+)"/, "SIMPLEX_SCALE")),
};

export const OCTAVE_OFFSET = grab(commonSrc, /OCTAVE_OFFSET = "vec3f\(([^)]+)\)"/, "OCTAVE_OFFSET").split(",").map(Number);
export const CELLS_MAX_JITTER = Number(grab(cellsSrc, /CELLS_MAX_JITTER = "([\d.]+)"/, "CELLS_MAX_JITTER"));
/** ROCK_M as three columns (WGSL's mat3x3f constructor is column-major). */
const rockM = grab(rockSrc, /ROCK_M = mat3x3f\(([^)]+)\)/, "ROCK_M").split(",").map(Number);
export const ROCK_COLS = [rockM.slice(0, 3), rockM.slice(3, 6), rockM.slice(6, 9)];

/** pcg3d, as noise_hash in common.ts, on int32 cell coordinates. */
export function hash3(x, y, z) {
  let a = (Math.imul(x | 0, 1664525) + 1013904223) >>> 0;
  let b = (Math.imul(y | 0, 1664525) + 1013904223) >>> 0;
  let c = (Math.imul(z | 0, 1664525) + 1013904223) >>> 0;
  a = (a + Math.imul(b, c)) >>> 0;
  b = (b + Math.imul(c, a)) >>> 0;
  c = (c + Math.imul(a, b)) >>> 0;
  a = (a ^ (a >>> 16)) >>> 0;
  b = (b ^ (b >>> 16)) >>> 0;
  c = (c ^ (c >>> 16)) >>> 0;
  a = (a + Math.imul(b, c)) >>> 0;
  b = (b + Math.imul(c, a)) >>> 0;
  c = (c + Math.imul(a, b)) >>> 0;
  return [a, b, c];
}

/** noise_signed: a hash word to -1..1. */
export const signed = (h) => (h >>> 8) / 8388608 - 1;

/** nb_edge: one of the 12 cube edge directions. */
export function edge(h) {
  const k = h % 12;
  const a = k & 1 ? -1 : 1;
  const b = k & 2 ? -1 : 1;
  const axis = k >> 2;
  return axis === 0 ? [a, b, 0] : axis === 1 ? [a, 0, b] : [0, a, b];
}

/** mulberry32, a small seeded generator, so runs repeat. */
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const clampQ = (q) => q.map((v) => clamp(v, -1e9, 1e9));

/** nb_gradient_g / nb_value_g without the scale: { v, g }. */
export function cornerNoise(kind, q) {
  const b = q.map(Math.floor);
  const f = [q[0] - b[0], q[1] - b[1], q[2] - b[2]];
  const u = f.map((t) => t * t * t * (t * (t * 6 - 15) + 10));
  const du = f.map((t) => 30 * t * t * (t * (t - 2) + 1));
  let s = 0;
  const g = [0, 0, 0];
  for (let k = 0; k < 8; k++) {
    const o = [k & 1, (k >> 1) & 1, k >> 2];
    const w = o.map((oi, i) => (oi ? u[i] : 1 - u[i]));
    const dw = o.map((oi, i) => (oi ? du[i] : -du[i]));
    const h = hash3(b[0] + o[0], b[1] + o[1], b[2] + o[2]);
    const r = [signed(h[0]), signed(h[1]), signed(h[2])];
    const a = kind === "gradient" ? r[0] * (f[0] - o[0]) + r[1] * (f[1] - o[1]) + r[2] * (f[2] - o[2]) : r[0];
    const ww = w[0] * w[1] * w[2];
    s += ww * a;
    g[0] += a * dw[0] * w[1] * w[2];
    g[1] += a * w[0] * dw[1] * w[2];
    g[2] += a * w[0] * w[1] * dw[2];
    if (kind === "gradient") {
      g[0] += ww * r[0];
      g[1] += ww * r[1];
      g[2] += ww * r[2];
    }
  }
  return { v: s, g };
}

/** nb_simplex_frame: the skewed cell and the offsets of its four corners. */
export function simplexFrame(q) {
  const sk = (q[0] + q[1] + q[2]) / 3;
  const s = q.map((v) => Math.floor(v + sk));
  const us = (s[0] + s[1] + s[2]) / 6;
  const x0 = [q[0] - s[0] + us, q[1] - s[1] + us, q[2] - s[2] + us];
  const e = [x0[0] >= x0[1] ? 1 : 0, x0[1] >= x0[2] ? 1 : 0, x0[2] >= x0[0] ? 1 : 0];
  const lzxy = [1 - e[2], 1 - e[0], 1 - e[1]];
  const i1 = e.map((v, i) => Math.min(v, lzxy[i]));
  const i2 = e.map((v, i) => Math.max(v, lzxy[i]));
  return { s, x0, offs: [[0, 0, 0], i1, i2, [1, 1, 1]] };
}

/** One simplex vertex's kernel term and its gradient, added into acc. */
function simplexTerm(acc, s, x0, off) {
  const n = off[0] + off[1] + off[2];
  const x = [x0[0] - off[0] + n / 6, x0[1] - off[1] + n / 6, x0[2] - off[2] + n / 6];
  const t = Math.max(0.5 - (x[0] * x[0] + x[1] * x[1] + x[2] * x[2]), 0);
  const gr = edge(hash3(s[0] + off[0], s[1] + off[1], s[2] + off[2])[0]);
  const gx = gr[0] * x[0] + gr[1] * x[1] + gr[2] * x[2];
  const t3 = t * t * t;
  acc.v += t3 * t * gx;
  for (let i = 0; i < 3; i++) {
    acc.g[i] += t3 * t * gr[i] - 8 * t3 * gx * x[i];
  }
}

/** nb_simplex_g without the scale. */
export function simplexNoise(q) {
  const { s, x0, offs } = simplexFrame(q);
  const acc = { v: 0, g: [0, 0, 0] };
  for (const off of offs) {
    simplexTerm(acc, s, x0, off);
  }
  return acc;
}

/** The same sum over every vertex with skewed offsets -1..2, to check the four corners suffice. */
export function simplexBrute(q) {
  const { s, x0 } = simplexFrame(q);
  const acc = { v: 0, g: [0, 0, 0] };
  for (let k = 0; k < 64; k++) {
    simplexTerm(acc, s, x0, [(k & 3) - 1, ((k >> 2) & 3) - 1, (k >> 4) - 1]);
  }
  return acc;
}

/** A basis with its scale, as the WGSL's nb_<kind>_g. */
export function basisSample(kind, q) {
  const r = kind === "simplex" ? simplexNoise(q) : cornerNoise(kind, q);
  const k = SCALE[kind];
  return { v: k * r.v, g: [k * r.g[0], k * r.g[1], k * r.g[2]] };
}

/** noise_cells' F1 and F2, with jitter j (Randomness times CELLS_MAX_JITTER). */
export function cells(p, j) {
  const q = clampQ(p);
  const b = q.map(Math.floor);
  const f = [q[0] - b[0], q[1] - b[1], q[2] - b[2]];
  let f1 = 1e9;
  let f2 = 1e9;
  for (let k = 0; k < 27; k++) {
    const o = [(k % 3) - 1, (Math.trunc(k / 3) % 3) - 1, Math.trunc(k / 9) - 1];
    const h = hash3(b[0] + o[0], b[1] + o[1], b[2] + o[2]);
    const d0 = f[0] - (o[0] + 0.5 + j * signed(h[0]));
    const d1 = f[1] - (o[1] + 0.5 + j * signed(h[1]));
    const d2 = f[2] - (o[2] + 0.5 + j * signed(h[2]));
    const r = Math.sqrt(d0 * d0 + d1 * d1 + d2 * d2);
    if (r < f1) {
      f2 = f1;
      f1 = r;
    } else if (r < f2) {
      f2 = r;
    }
  }
  return { f1, f2 };
}

function rockSmin(a, b, k) {
  const kk = Math.max(k, 1e-6);
  const h = clamp(0.5 + (0.5 * (b - a)) / kk, 0, 1);
  return b + (a - b) * h - kk * h * (1 - h);
}

/** rock_base: the nearest of the spheres on the cell's eight corners. */
export function rockBase(p, size) {
  const i = p.map(Math.floor);
  const f = [p[0] - i[0], p[1] - i[1], p[2] - i[2]];
  let d = 1e10;
  for (let k = 0; k < 8; k++) {
    const o = [k & 1, (k >> 1) & 1, k >> 2];
    const h = hash3(i[0] + o[0], i[1] + o[1], i[2] + o[2]);
    const r = (size * 0.5 * (h[0] >>> 8)) / 16777216;
    d = Math.min(d, Math.hypot(f[0] - o[0], f[1] - o[1], f[2] - o[2]) - r);
  }
  return d;
}

/** sdf_rock, as rock.ts writes it. */
export function sdfRock(d0, p, scale, octaves, size, band, smoothness, skip = true) {
  const nOct = Math.trunc(clamp(octaves, 1, 8));
  const sc = clamp(scale, 1e-3, 1e4);
  const sz = clamp(size, 0, 1);
  const bw = Math.max(band, 0);
  const sm = Math.max(smoothness, 1e-3);
  let d = d0;
  let s = 1 / sc;
  let q = clampQ(p.map((v) => v * sc));
  const M = ROCK_COLS;
  for (let i = 0; i < nOct; i++) {
    const e = d - bw * s;
    // rock.ts skips the lumps where they can't reach; skip = false checks that changes nothing
    const clipped = skip && e - 0.8661 * s >= Math.max(sm * s, 1e-6) ? e : -rockSmin(-s * rockBase(q, sz), -e, sm * s);
    d = rockSmin(clipped, d, sm * s);
    q = [0, 1, 2].map((r) => M[0][r] * q[0] + M[1][r] * q[1] + M[2][r] * q[2]);
    s *= 0.5;
  }
  return d;
}
