import type { EmitContext } from "../../codegen/context.js";

/** What one noise call adds to compile time, in emissions (about 28 ms; plan 0004). */
export const NOISE_COST = 15;

/** The octave styles of the lattice noises (plan 0009). */
export enum NoiseStyle {
  FBM,
  RIDGED,
  TURBULENCE,
}

/** What a helper needs from the context. */
export type HelperHost = Pick<EmitContext, "helper">;

/** The hash the noises share, under the helper name the first noise used. */
export const NOISE_HASH = `
// pcg3d (Jarzynski and Olano, "Hash Functions for GPU Rendering")
fn noise_hash(c: vec3i) -> vec3u {
  var v = bitcast<vec3u>(c) * 1664525u + 1013904223u;
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v = v ^ (v >> vec3u(16u));
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  return v;
}

// Maps a hash to -1..1.
fn noise_signed(h: vec3u) -> vec3f {
  return vec3f(h >> vec3u(8u)) / 8388608.0 - 1.0;
}`;

/** A noise value and its gradient in noise space, for the _grad functions. */
export const NOISE_SAMPLE = `
struct NoiseSample {
  v: f32,
  g: vec3f,
}`;

export function hashHelper(ctx: HelperHost): void {
  ctx.helper("noise", NOISE_HASH);
}

export function sampleHelper(ctx: HelperHost): void {
  ctx.helper("noise_sample", NOISE_SAMPLE);
}

/** The offset of octave i's lattice, so the octaves don't line up at 0. */
export const OCTAVE_OFFSET = "vec3f(17.137, 31.711, 47.293)";

/** Clamps a noise-space point, so a huge or infinite input stays finite. */
export const CLAMP_Q = "clamp(q0, vec3f(-1e9), vec3f(1e9))";
