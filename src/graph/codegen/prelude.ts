import { helperPrelude } from "../expr/index.js";

/**
 * Types and helpers every compiled module starts with. The module does not declare its
 * bindings: the renderer prepends `params` (var<storage, read> array<vec4f>) along with
 * the rest of its pipeline layout.
 */
export function prelude(): string {
  return `struct SdfHit {
  d: f32,
  mat: u32,
  plocal: vec3f,
}

struct ShadeInput {
  P: vec3f,
  Plocal: vec3f,
  N: vec3f,
  V: vec3f,
}

struct Surface {
  base_color: vec3f,
  roughness: f32,
  metallic: f32,
  emission: vec3f,
  // reflectance of a non-metal facing the viewer, as a fraction of 8%
  specular: f32,
}

fn sdf_empty(p: vec3f) -> SdfHit {
  return SdfHit(1e10, 0u, p);
}

fn surface_default() -> Surface {
  return Surface(vec3f(0.8), 0.5, 0.0, vec3f(0.0), 0.5);
}

fn surface_mix(a: Surface, b: Surface, t: f32) -> Surface {
  return Surface(
    mix(a.base_color, b.base_color, t),
    mix(a.roughness, b.roughness, t),
    mix(a.metallic, b.metallic, t),
    mix(a.emission, b.emission, t),
    mix(a.specular, b.specular, t),
  );
}

fn sdf_min(a: SdfHit, b: SdfHit) -> SdfHit {
  if (a.d <= b.d) {
    return a;
  }
  return b;
}

// Polynomial smooth min. Material and local point switch at the blend midpoint.
fn sdf_smin(a: SdfHit, b: SdfHit, k: f32) -> SdfHit {
  let kk = max(k, 1e-6);
  let h = clamp(0.5 + 0.5 * (b.d - a.d) / kk, 0.0, 1.0);
  let d = mix(b.d, a.d, h) - kk * h * (1.0 - h);
  if (h >= 0.5) {
    return SdfHit(d, a.mat, a.plocal);
  }
  return SdfHit(d, b.mat, b.plocal);
}

fn sdf_max(a: SdfHit, b: SdfHit) -> SdfHit {
  if (a.d >= b.d) {
    return a;
  }
  return b;
}

// A minus B: where B's surface bounds the result (the cut face), B supplies the material.
fn sdf_sub(a: SdfHit, b: SdfHit) -> SdfHit {
  if (a.d >= -b.d) {
    return a;
  }
  return SdfHit(-b.d, b.mat, b.plocal);
}

fn sdf_neg(a: SdfHit) -> SdfHit {
  return SdfHit(-a.d, a.mat, a.plocal);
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
fn sdf_warp(dc: f32, k: f32, r: f32, reach: f32) -> f32 {
  let x = sdf_warp_step(dc, k, r);
  return select(x, max(x, r - reach), dc > 0.0);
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
