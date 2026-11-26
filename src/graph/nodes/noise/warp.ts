import { CLAMP_Q, OCTAVE_OFFSET, sampleHelper, type HelperHost } from "./common.js";
import { basisGrad, gradientHessian, latticeNoise, OCTAVES_HEAD, type LatticeKind } from "./lattice.js";
import { NoiseStyle } from "./common.js";

/*
 * Eroded fBm (Quilez, "noise derivatives"): each octave is damped by the gradient the octaves
 * before it built up, so slopes stay smooth and valleys sharp. Its slope bound would need the
 * second derivatives, so it's shading only (plan 0009).
 */
const eroded = (kind: LatticeKind) => `
fn noise_eroded_${kind}(p0: vec3f, detail: f32, roughness: f32, lacunarity: f32, erosion: f32) -> f32 {${OCTAVES_HEAD}
  let k = clamp(erosion, 0.0, 16.0);
  var sum = 0.0;
  var d = vec3f(0.0);
  for (var i = 0u; i < octaves; i++) {
    let q0 = p0 * freq + ${OCTAVE_OFFSET} * f32(i + 1u);
    let n = nb_${kind}_g(${CLAMP_Q});
    d += n.g;
    sum += amp * n.v / (1.0 + k * dot(d, d));
    total += amp;
    amp *= gain;
    freq *= lac;
  }
  return sum / total;
}`;

export function erodedHelper(ctx: HelperHost, kind: LatticeKind): string {
  basisGrad(ctx, kind);
  ctx.helper(`noise_eroded_${kind}`, eroded(kind));
  return `noise_eroded_${kind}`;
}

/*
 * The gradient twin of eroded gradient noise, in p0 (plan 0008). Octave i's term is
 * amp n / (1 + k D·D), where D sums the octaves' basis gradients so far. n's gradient in p0 is
 * freq g, and D's is M = Σ freq H, which is symmetric, so ∇(D·D) = 2 M D.
 */
const ERODED_GRAD = `
fn noise_eroded_gradient_grad(p0: vec3f, detail: f32, roughness: f32, lacunarity: f32, erosion: f32) -> NoiseSample {${OCTAVES_HEAD}
  let k = clamp(erosion, 0.0, 16.0);
  var sum = 0.0;
  var g = vec3f(0.0);
  var d = vec3f(0.0);
  var m = mat3x3f();
  for (var i = 0u; i < octaves; i++) {
    let q0 = p0 * freq + ${OCTAVE_OFFSET} * f32(i + 1u);
    let n = nb_gradient_h(${CLAMP_Q});
    d += n.g;
    m += n.h * freq;
    let den = 1.0 + k * dot(d, d);
    sum += amp * n.v / den;
    g += amp * (freq * n.g - (2.0 * k * n.v / den) * (m * d)) / den;
    total += amp;
    amp *= gain;
    freq *= lac;
  }
  return NoiseSample(sum / total, g / total);
}`;

/** The gradient twin of erodedHelper(ctx, "gradient"): the same arguments, returning a NoiseSample. */
export function erodedGradHelper(ctx: HelperHost): string {
  sampleHelper(ctx);
  gradientHessian(ctx);
  ctx.helper("noise_eroded_gradient_grad", ERODED_GRAD);
  return "noise_eroded_gradient_grad";
}

/** Where the warp's three channels sample, so they're unrelated. Exported for the warp's dual. */
export const WARP_CHANNELS: readonly string[] = ["vec3f(0.0)", "vec3f(57.31, 11.97, 83.13)", "vec3f(29.71, 91.37, 7.53)"];


/**
 * Domain warp: v + strength · w(scale · v), with w three gradient-noise fBms, each about -1..1.
 * Returns the WGSL of the warped point.
 */
export function warpExpr(ctx: HelperHost, v: string, strength: string, scale: string, detail: string): string {
  const { fn } = latticeNoise(ctx, "gradient", NoiseStyle.FBM);
  // the first version's fBm returns 0..1, so recentre it
  const ch = (off: string) => `(2.0 * ${fn}(${v} * ${scale} + ${off}, ${detail}, 0.5, 2.0) - 1.0)`;
  return `(${v} + ${strength} * vec3f(${WARP_CHANNELS.map(ch).join(", ")}))`;
}
