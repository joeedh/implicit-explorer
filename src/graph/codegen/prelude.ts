import { helperPrelude } from "../expr/index.js";

/**
 * Types and helpers every compiled module starts with. The module does not declare its
 * bindings: the renderer prepends `params` (var<storage, read> array<vec4f>) along with
 * the rest of its pipeline layout.
 *
 * `scaled` says whether any node scales distances down. If none does, `near` always equals
 * `d`, and the combine operators leave out the work of keeping track of it: about 9% of an
 * evaluation and 16% of the compile time of a scene of smooth unions.
 *
 * `localJacobian` says whether any material's gradient reads ShadeInput.J. The kernels
 * estimate J from their normal taps only when LOCAL_JACOBIAN is true (plan 0008).
 *
 * `subsurface` says whether any Principled node has subsurface scattering. The path tracer's
 * random walk is compiled out when it is false (plan 0011).
 */
export function prelude(scaled: boolean, localJacobian = false, subsurface = false): string {
  return `const LOCAL_JACOBIAN = ${localJacobian};
const SUBSURFACE = ${subsurface};

struct SdfHit {
  d: f32,
  // d before nodes scaled it down to keep it safe to march. Ambient occlusion needs it,
  // since a short d otherwise looks like something nearby.
  near: f32,
  mat: u32,
  plocal: vec3f,
}

struct ShadeInput {
  P: vec3f,
  Plocal: vec3f,
  N: vec3f,
  V: vec3f,
  // ∂Plocal/∂P: column k is how Plocal moves along world axis k. Zero where it isn't known.
  J: mat3x3f,
}

struct Surface {
  base_color: vec3f,
  roughness: f32,
  metallic: f32,
  emission: vec3f,
  // reflectance of a non-metal facing the viewer, as a fraction of 8%
  specular: f32,
  // the normal to shade with; the kernels sanitize it and fall back to the geometric one
  normal: vec3f,
  // the share of the diffuse reflection that scatters under the surface, 0 to 1
  subsurface: f32,
  // the mean free path of that scattering in each color channel, in scene units
  sss_radius: vec3f,
}

fn sdf_empty(p: vec3f) -> SdfHit {
  return SdfHit(1e10, 1e10, 0u, p);
}

// A distance that no node has scaled.
fn sdf_hit(d: f32, p: vec3f) -> SdfHit {
  return SdfHit(d, d, 0u, p);
}

fn surface_default(n: vec3f) -> Surface {
  return Surface(vec3f(0.8), 0.5, 0.0, vec3f(0.0), 0.5, n, 0.0, vec3f(0.2));
}

fn surface_mix(a: Surface, b: Surface, t: f32) -> Surface {
  return Surface(
    mix(a.base_color, b.base_color, t),
    mix(a.roughness, b.roughness, t),
    mix(a.metallic, b.metallic, t),
    mix(a.emission, b.emission, t),
    mix(a.specular, b.specular, t),
    mix(a.normal, b.normal, t),
    mix(a.subsurface, b.subsurface, t),
    mix(a.sss_radius, b.sss_radius, t),
  );
}

// The nearer one by d, but the smaller near of the two, which keeps near continuous.
fn sdf_min(a: SdfHit, b: SdfHit) -> SdfHit {
${scaled ? `  let near = min(a.near, b.near);
  if (a.d <= b.d) {
    return SdfHit(a.d, near, a.mat, a.plocal);
  }
  return SdfHit(b.d, near, b.mat, b.plocal);` : `  if (a.d <= b.d) {
    return a;
  }
  return b;`}
}

// Polynomial smooth min. Material and local point switch at the blend midpoint.
fn sdf_smin(a: SdfHit, b: SdfHit, k: f32) -> SdfHit {
  let kk = max(k, 1e-6);
  let h = clamp(0.5 + 0.5 * (b.d - a.d) / kk, 0.0, 1.0);
  let d = mix(b.d, a.d, h) - kk * h * (1.0 - h);
  let near = ${scaled ? "mix(b.near, a.near, h) - kk * h * (1.0 - h)" : "d"};
  if (h >= 0.5) {
    return SdfHit(d, near, a.mat, a.plocal);
  }
  return SdfHit(d, near, b.mat, b.plocal);
}

fn sdf_max(a: SdfHit, b: SdfHit) -> SdfHit {
${scaled ? `  let near = max(a.near, b.near);
  if (a.d >= b.d) {
    return SdfHit(a.d, near, a.mat, a.plocal);
  }
  return SdfHit(b.d, near, b.mat, b.plocal);` : `  if (a.d >= b.d) {
    return a;
  }
  return b;`}
}

// A minus B: where B's surface bounds the result (the cut face), B supplies the material.
fn sdf_sub(a: SdfHit, b: SdfHit) -> SdfHit {
${scaled ? `  let near = max(a.near, -b.near);
  if (a.d >= -b.d) {
    return SdfHit(a.d, near, a.mat, a.plocal);
  }
  return SdfHit(-b.d, near, b.mat, b.plocal);` : `  if (a.d >= -b.d) {
    return a;
  }
  return sdf_neg(b);`}
}

fn sdf_neg(a: SdfHit) -> SdfHit {
  return SdfHit(-a.d, -a.near, a.mat, a.plocal);
}

fn sdf_smax(a: SdfHit, b: SdfHit, k: f32) -> SdfHit {
  return sdf_neg(sdf_smin(sdf_neg(a), sdf_neg(b), k));
}

fn sdf_ssub(a: SdfHit, b: SdfHit, k: f32) -> SdfHit {
  return sdf_neg(sdf_smin(sdf_neg(a), b, k));
}

// The safe distance through a warp that stretches space by at most L(r) = 1 + k r at
// distance r from its axis: the largest x with x * L(r + x) = |dc|, a root of
// k x^2 + (1 + k r) x - |dc| = 0, in the form that's stable at k = 0. See plan 0003.
fn sdf_warp_step(dc: f32, k: f32, r: f32) -> f32 {
  let a = 1.0 + k * r;
  let ad = abs(dc);
  return sign(dc) * 2.0 * ad / (a + sqrt(a * a + 4.0 * k * ad));
}

// A warp's distance, given that its shape lies within reach of the warp's axis (which the
// warp preserves). Outside that cylinder, the distance to it is a second lower bound, and
// far from the axis a much larger one than the warp's own.
fn sdf_warp(h: SdfHit, k: f32, r: f32, reach: f32) -> SdfHit {
  let x = sdf_warp_step(h.d, k, r);
  let d = select(x, max(x, r - reach), h.d > 0.0);
  return SdfHit(d, select(h.near, max(h.near, d), h.d > 0.0), h.mat, h.plocal);
}

fn sdf_nearer(a: SdfHit, b: SdfHit) -> SdfHit {
  if (abs(a.d) <= abs(b.d)) {
    return a;
  }
  return b;
}

${helperPrelude()}
`;
}

/** WGSL a renderer or validator prepends so the module's params reference resolves. */
export const PARAMS_DECL = "@group(0) @binding(0) var<storage, read> params: array<vec4f>;";

/**
 * The wavelet noise's tile (nodes/noise/wavelet.ts), which the renderer always binds next to
 * the params. Binding 8 is one no tool uses for its own buffers.
 */
export const WAVELET_DECL = "@group(0) @binding(8) var<storage, read> wavelet_tile: array<f32>;";
