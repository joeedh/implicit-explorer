import { bound, type Bound, type BoundContext } from "../../codegen/bounds.js";
import { BASIS_SLOPE, type LatticeKind } from "./lattice.js";
import { waveletSlopeBound } from "./wavelet_bound.js";

/**
 * A basis's slope bound in noise space, scale factor included: the worst case over every hash
 * outcome (tools/noise_bounds.mjs), or over the wavelet tile.
 */
export function basisSlope(kind: LatticeKind): number {
  return kind === "wavelet" ? waveletSlopeBound() : BASIS_SLOPE[kind];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const NUDGE = 1 + 1e-6;

/**
 * How much the octave loop multiplies a basis's slope: Σ aᵢfᵢ / Σ aᵢ, with OCTAVES_HEAD's
 * clamps. It grows with each argument, so upper bounds of them give an upper bound of it.
 */
export function octaveGain(detail: number, roughness: number, lacunarity: number): number {
  // a little up, so an upper bound a hair under the GPU's f32 Detail can't drop an octave
  const octaves = Math.trunc(clamp(detail * NUDGE, 1, 8));
  const gain = clamp(roughness, 0, 1);
  const lac = clamp(lacunarity, 1, 8);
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
  return af / total;
}

/** An upper bound of |v| for a value that doesn't change over space: exact when the CPU knows it. */
function upper(b: Bound): (() => number) | undefined {
  const { exact } = b;
  return exact !== undefined ? () => Math.abs(exact()) : b.M;
}

/** The sampled point's bound: the Vector input when linked, else the scope's point itself. */
export function pointBound(ctx: BoundContext): Bound {
  return ctx.linked("vector") ? ctx.input("vector") : bound(() => 1);
}

/**
 * The bound of a noise of `point` whose settings must not change over space. `slope` gets
 * upper bounds of the settings and returns the slope in the noise's own space.
 */
export function noiseBound(
  ctx: BoundContext,
  settings: readonly string[],
  slope: (values: number[]) => number,
  M?: () => number
): Bound {
  const point = pointBound(ctx);
  const inputs = settings.map((k) => ctx.input(k));
  if (inputs.some((b) => b.varies)) {
    return bound(undefined, M);
  }
  if (!point.varies) {
    return { varies: false, L: () => 0, M };
  }
  const uppers = inputs.map(upper);
  const pl = point.L;
  if (pl === undefined || uppers.some((u) => u === undefined)) {
    return bound(undefined, M);
  }
  return bound(() => slope(uppers.map((u) => u!())) * pl(), M);
}
