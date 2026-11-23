import type { EmitContext } from "../../codegen/context.js";

export type NoiseFn = "gradient" | "value";

/** What one noise call adds to compile time, in emissions (about 28 ms; plan 0004). */
export const NOISE_COST = 15;

/**
 * Stretches each kind to use most of 0..1. Plain gradient noise clusters around the middle.
 * Checked by tools/noise_check.mjs.
 */
const CONTRAST: Record<NoiseFn, string> = { gradient: "1.6", value: "1.0" };

const COMMON = `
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

const CORNER: Record<NoiseFn, string> = {
  gradient: "dot(noise_signed(noise_hash(c + vec3i(o))), f - corner)",
  value: "noise_signed(noise_hash(c + vec3i(o))).x",
};

/*
 * fBm before the final clamp to 0..1. The corners are visited by a loop: writing the eight
 * out costs three times the compile time per call. Every input can be driven by a link, so
 * all of them are clamped. The offsets keep the octaves' lattices from lining up at 0.
 */
const fbm = (kind: NoiseFn) => `
fn noise_${kind}(p0: vec3f, detail: f32, roughness: f32, lacunarity: f32) -> f32 {
  let octaves = u32(clamp(detail, 1.0, 8.0));
  let gain = clamp(roughness, 0.0, 1.0);
  let lac = clamp(lacunarity, 1.0, 8.0);
  var freq = 1.0;
  var amp = 1.0;
  var total = 0.0;
  var sum = 0.0;
  for (var i = 0u; i < octaves; i++) {
    let offset = vec3f(17.137, 31.711, 47.293) * f32(i + 1u);
    let q = clamp(p0 * freq + offset, vec3f(-1e9), vec3f(1e9));
    let b = floor(q);
    let c = vec3i(b);
    let f = q - b;
    let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    for (var k = 0u; k < 8u; k++) {
      let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
      let corner = vec3f(o);
      let w = mix(1.0 - u, u, corner);
      sum += amp * w.x * w.y * w.z * ${CORNER[kind]};
    }
    total += amp;
    amp *= gain;
    freq *= lac;
  }
  return 0.5 + 0.5 * ${CONTRAST[kind]} * sum / total;
}`;

/** Adds the noise functions to the module and returns the one to call. */
export function noiseHelper(ctx: Pick<EmitContext, "helper">, kind: NoiseFn): string {
  ctx.helper("noise", COMMON);
  ctx.helper(`noise_${kind}`, fbm(kind));
  return `noise_${kind}`;
}

/** Both functions with what they need, for tools/noise_check.mjs. */
export function noiseModule(): string {
  return [COMMON, fbm("gradient"), fbm("value")].join("\n");
}
