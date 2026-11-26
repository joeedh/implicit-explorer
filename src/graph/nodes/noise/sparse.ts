import { hashHelper, sampleHelper, type HelperHost } from "./common.js";

/** Most impulses per cell; each costs 27 kernel evaluations. */
export const MAX_IMPULSES = 16;

/*
 * Sparse convolution over the 3×3×3 cells around the point: `impulses` random points per cell,
 * each with a random weight, under a kernel that ends smoothly at one cell's distance, so the
 * 27 cells cover it and nothing jumps. The Gabor kind multiplies the kernel by a Gaussian and a
 * cosine along a direction (random per impulse when the direction is zero).
 */
const sparse = (gabor: boolean) => `
fn noise_${gabor ? "gabor" : "sparse"}(p: vec3f, impulses: f32${gabor ? ", frequency: f32, dir: vec3f, bandwidth: f32" : ""}) -> f32 {
  let q = clamp(p, vec3f(-1e9), vec3f(1e9));
  let b = floor(q);
  let c = vec3i(b);
  let f = q - b;
  let n = u32(clamp(impulses, 1.0, ${MAX_IMPULSES}.0));${
    gabor
      ? `
  let freq = clamp(frequency, 0.0, 16.0);
  let a = clamp(bandwidth, 0.05, 4.0);
  // clamped first, since an infinite component would make dir / dl NaN
  let dc = clamp(dir, vec3f(-1e9), vec3f(1e9));
  let dl = length(dc);
  let fixed_dir = select(vec3f(0.0), dc / dl, dl > 1e-6);`
      : ""
  }
  var sum = 0.0;
  for (var k = 0; k < 27; k++) {
    let o = vec3i(k % 3, (k / 3) % 3, k / 9) - 1;
    let hc = noise_hash(c + o);
    for (var i = 0u; i < n; i++) {
      let h = noise_hash(bitcast<vec3i>(hc ^ vec3u((i + 1u) * 2654435769u)));
      let d = f - (vec3f(o) + vec3f(h >> vec3u(8u)) / 16777216.0);
      let r2 = dot(d, d);
      let win = max(1.0 - r2, 0.0);
      let weight = f32(h.x & 65535u) / 32767.5 - 1.0;${
        gabor
          ? `
      let h2 = noise_hash(bitcast<vec3i>(h));
      let rnd = normalize(noise_signed(h2) + vec3f(1e-6));
      let w = select(rnd, fixed_dir, dl > 1e-6);
      sum += weight * win * win * win * exp(-3.14159265 * a * a * r2) * cos(6.28318531 * freq * dot(w, d));`
          : `
      sum += weight * win * win * win;`
      }
    }
  }
  return sum / sqrt(f32(n));
}`;

/*
 * The gradient twins, in q, for gradients (plan 0008). With win = 1 - r² and d the offset from
 * an impulse, ∇win³ = -6 win² d. Gabor's term is win³ · G · C with G = exp(-π a² r²) and
 * C = cos(2π f w·d), so ∇G = -2π a² G d and ∇C = -2π f sin(2π f w·d) w. The value is computed
 * exactly as in sparse() above.
 */
const sparseGrad = (gabor: boolean) => `
fn noise_${gabor ? "gabor" : "sparse"}_grad(p: vec3f, impulses: f32${gabor ? ", frequency: f32, dir: vec3f, bandwidth: f32" : ""}) -> NoiseSample {
  let q = clamp(p, vec3f(-1e9), vec3f(1e9));
  let b = floor(q);
  let c = vec3i(b);
  let f = q - b;
  let n = u32(clamp(impulses, 1.0, ${MAX_IMPULSES}.0));${
    gabor
      ? `
  let freq = clamp(frequency, 0.0, 16.0);
  let a = clamp(bandwidth, 0.05, 4.0);
  let dc = clamp(dir, vec3f(-1e9), vec3f(1e9));
  let dl = length(dc);
  let fixed_dir = select(vec3f(0.0), dc / dl, dl > 1e-6);`
      : ""
  }
  var sum = 0.0;
  var g = vec3f(0.0);
  for (var k = 0; k < 27; k++) {
    let o = vec3i(k % 3, (k / 3) % 3, k / 9) - 1;
    let hc = noise_hash(c + o);
    for (var i = 0u; i < n; i++) {
      let h = noise_hash(bitcast<vec3i>(hc ^ vec3u((i + 1u) * 2654435769u)));
      let d = f - (vec3f(o) + vec3f(h >> vec3u(8u)) / 16777216.0);
      let r2 = dot(d, d);
      let win = max(1.0 - r2, 0.0);
      let weight = f32(h.x & 65535u) / 32767.5 - 1.0;
      let w3 = win * win * win;
      let dw3 = -6.0 * win * win * d;${
        gabor
          ? `
      let h2 = noise_hash(bitcast<vec3i>(h));
      let rnd = normalize(noise_signed(h2) + vec3f(1e-6));
      let w = select(rnd, fixed_dir, dl > 1e-6);
      let ga = exp(-3.14159265 * a * a * r2);
      let ph = 6.28318531 * freq * dot(w, d);
      let co = cos(ph);
      sum += weight * w3 * ga * co;
      g += weight * ga * (dw3 * co - w3 * co * 6.28318531 * a * a * d - w3 * sin(ph) * 6.28318531 * freq * w);`
          : `
      sum += weight * w3;
      g += weight * dw3;`
      }
    }
  }
  let s = 1.0 / sqrt(f32(n));
  return NoiseSample(sum * s, g * s);
}`;

export function sparseHelper(ctx: HelperHost, gabor: boolean): string {
  hashHelper(ctx);
  const name = gabor ? "noise_gabor" : "noise_sparse";
  ctx.helper(name, sparse(gabor));
  return name;
}

/** The gradient twin of sparseHelper's function: the same arguments, returning a NoiseSample. */
export function sparseGradHelper(ctx: HelperHost, gabor: boolean): string {
  hashHelper(ctx);
  sampleHelper(ctx);
  const name = `noise_${gabor ? "gabor" : "sparse"}_grad`;
  ctx.helper(name, sparseGrad(gabor));
  return name;
}

export function sparseModule(): string {
  return [sparse(false), sparse(true)].join("\n");
}
