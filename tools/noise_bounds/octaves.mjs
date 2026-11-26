/**
 * The Noise node's octave sum, its output mapping, and its slope bound (plan 0009, "Octave
 * styles"), for tools/noise_bounds.mjs and for the codegen's bound rules to copy.
 */
import { basisSample, OCTAVE_OFFSET, SCALE } from "./ports.mjs";

/** The styles, numbered as NoiseStyle in common.ts. */
export const STYLE = { FBM: 0, RIDGED: 1, TURBULENCE: 2 };
export const STYLE_NAME = ["fBm", "ridged", "turbulence"];

/**
 * Each basis's worst-case slope before its scale factor, rounded up from the rigorous upper
 * bound that `node tools/noise_bounds.mjs` prints. `--check` fails if a computed bound exceeds
 * one of these (with --quick, whose bound is looser, if the achieved slope does).
 */
export const L0_RAW = { gradient: 4.64, value: 3.762, simplex: 0.0909 };

/** L₀ with the scale factor the WGSL applies, which lattice.ts sets. Wavelet's comes from its tile. */
export const L0 = {
  gradient: L0_RAW.gradient * SCALE.gradient,
  value: L0_RAW.value * SCALE.value,
  simplex: L0_RAW.simplex * SCALE.simplex,
};

/** The contrast C of each style's output mapping. 1 for all: the bases are prescaled. */
export const CONTRAST = [1, 1, 1];

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

/** The octave loop's head, as OCTAVES_HEAD in lattice.ts. */
function head(detail, roughness, lacunarity) {
  return {
    octaves: Math.trunc(clamp(detail, 1, 8)),
    gain: clamp(roughness, 0, 1),
    lac: clamp(lacunarity, 1, 8),
  };
}

/** noise_<kind>_<style> (or the legacy fBm, the same function): the raw octave sum. */
export function octaveNoise(kind, style, p0, detail, roughness, lacunarity) {
  const { octaves, gain, lac } = head(detail, roughness, lacunarity);
  let freq = 1;
  let amp = 1;
  let total = 0;
  let sum = 0;
  for (let i = 0; i < octaves; i++) {
    const q = [0, 1, 2].map((a) => clamp(p0[a] * freq + OCTAVE_OFFSET[a] * (i + 1), -1e9, 1e9));
    const n = basisSample(kind, q).v;
    sum += amp * (style === STYLE.FBM ? n : style === STYLE.RIDGED ? 1 - Math.min(Math.abs(n), 1) : Math.min(Math.abs(n), 1));
    total += amp;
    amp *= gain;
    freq *= lac;
  }
  return sum / total;
}

/** The Noise node's Value output at point p, as TexNoise.emit writes it. */
export function noiseValue(kind, style, p, scale, detail, roughness, lacunarity) {
  const raw = octaveNoise(kind, style, [p[0] * scale, p[1] * scale, p[2] * scale], detail, roughness, lacunarity);
  const c = CONTRAST[style];
  return clamp(style === STYLE.FBM ? 0.5 + 0.5 * c * raw : c * raw, 0, 1);
}

/**
 * The Noise node's slope bound: `k · C · |Scale| · L₀ · (Σ aᵢ fᵢ) / A`, k = 0.5 for fBm.
 * Valid only when Scale, Detail, Roughness and Lacunarity are constant over space. `l0`
 * defaults to the kind's L0 (pass one for wavelet).
 */
export function octaveBound(kind, style, scale, detail, roughness, lacunarity, l0 = L0[kind]) {
  if (l0 === undefined) {
    throw new Error(`no L0 for the ${kind} noise`);
  }
  const { octaves, gain, lac } = head(detail, roughness, lacunarity);
  let freq = 1;
  let amp = 1;
  let total = 0;
  let af = 0;
  for (let i = 0; i < octaves; i++) {
    af += amp * freq;
    total += amp;
    amp *= gain;
    freq *= lac;
  }
  const k = style === STYLE.FBM ? 0.5 : 1;
  return (k * CONTRAST[style] * Math.abs(scale) * l0 * af) / total;
}
