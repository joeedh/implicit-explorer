const LOCAL_JACOBIAN = false;
const SUBSURFACE = false;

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
  let near = min(a.near, b.near);
  if (a.d <= b.d) {
    return SdfHit(a.d, near, a.mat, a.plocal);
  }
  return SdfHit(b.d, near, b.mat, b.plocal);
}

// Polynomial smooth min. Material and local point switch at the blend midpoint.
fn sdf_smin(a: SdfHit, b: SdfHit, k: f32) -> SdfHit {
  let kk = max(k, 1e-6);
  let h = clamp(0.5 + 0.5 * (b.d - a.d) / kk, 0.0, 1.0);
  let d = mix(b.d, a.d, h) - kk * h * (1.0 - h);
  let near = mix(b.near, a.near, h) - kk * h * (1.0 - h);
  if (h >= 0.5) {
    return SdfHit(d, near, a.mat, a.plocal);
  }
  return SdfHit(d, near, b.mat, b.plocal);
}

fn sdf_max(a: SdfHit, b: SdfHit) -> SdfHit {
  let near = max(a.near, b.near);
  if (a.d >= b.d) {
    return SdfHit(a.d, near, a.mat, a.plocal);
  }
  return SdfHit(b.d, near, b.mat, b.plocal);
}

// A minus B: where B's surface bounds the result (the cut face), B supplies the material.
fn sdf_sub(a: SdfHit, b: SdfHit) -> SdfHit {
  let near = max(a.near, -b.near);
  if (a.d >= -b.d) {
    return SdfHit(a.d, near, a.mat, a.plocal);
  }
  return SdfHit(-b.d, near, b.mat, b.plocal);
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

fn xm_rt(x: f32) -> f32 { return x; }
fn xm_mod1(a: f32, b: f32) -> f32 { return select(a - b * floor(a / b), 0.0, b == 0.0); }
fn xm_smoothstep1(e0: f32, e1: f32, x: f32) -> f32 {
  let d = e1 - e0;
  let t = clamp((x - e0) / select(d, 1.0, d == 0.0), 0.0, 1.0);
  return select(t * t * (3.0 - 2.0 * t), step(e0, x), d == 0.0);
}
fn xm_mod2(a: vec2f, b: vec2f) -> vec2f { return select(a - b * floor(a / b), vec2f(0.0), b == vec2f(0.0)); }
fn xm_smoothstep2(e0: vec2f, e1: vec2f, x: vec2f) -> vec2f {
  let d = e1 - e0;
  let t = clamp((x - e0) / select(d, vec2f(1.0), d == vec2f(0.0)), vec2f(0.0), vec2f(1.0));
  return select(t * t * (3.0 - 2.0 * t), step(e0, x), d == vec2f(0.0));
}
fn xm_normalize2(v: vec2f) -> vec2f { return v * inverseSqrt(max(dot(v, v), 1e-30)); }
fn xm_mod3(a: vec3f, b: vec3f) -> vec3f { return select(a - b * floor(a / b), vec3f(0.0), b == vec3f(0.0)); }
fn xm_smoothstep3(e0: vec3f, e1: vec3f, x: vec3f) -> vec3f {
  let d = e1 - e0;
  let t = clamp((x - e0) / select(d, vec3f(1.0), d == vec3f(0.0)), vec3f(0.0), vec3f(1.0));
  return select(t * t * (3.0 - 2.0 * t), step(e0, x), d == vec3f(0.0));
}
fn xm_normalize3(v: vec3f) -> vec3f { return v * inverseSqrt(max(dot(v, v), 1e-30)); }
fn xm_mod4(a: vec4f, b: vec4f) -> vec4f { return select(a - b * floor(a / b), vec4f(0.0), b == vec4f(0.0)); }
fn xm_smoothstep4(e0: vec4f, e1: vec4f, x: vec4f) -> vec4f {
  let d = e1 - e0;
  let t = clamp((x - e0) / select(d, vec4f(1.0), d == vec4f(0.0)), vec4f(0.0), vec4f(1.0));
  return select(t * t * (3.0 - 2.0 * t), step(e0, x), d == vec4f(0.0));
}
fn xm_normalize4(v: vec4f) -> vec4f { return v * inverseSqrt(max(dot(v, v), 1e-30)); }

fn s_5(p: vec3f) -> SdfHit {
  let t6 = sdf_hit(length(p) - params[8].x, p);
  return t6;
}

fn s_3(p: vec3f) -> SdfHit {
  let t4 = (mat3x3f(params[3].xyz, params[4].xyz, params[5].xyz) * (p - params[7].xyz)) * params[6].xyz;
  let h7 = s_5(t4);
  let t8 = SdfHit(h7.d * params[6].w, h7.near * params[6].w, h7.mat, h7.plocal);
  return t8;
}

fn s_26(p: vec3f) -> SdfHit {
  let t27 = max(params[10].xyz, vec3f(0.0));
  let t28 = clamp(params[11].x, 0.0, min(t27.x, min(t27.y, t27.z)));
  let t29 = abs(p) - t27 + vec3f(t28);
  let t30 = sdf_hit(length(max(t29, vec3f(0.0))) + min(max(t29.x, max(t29.y, t29.z)), 0.0) - t28, p);
  return t30;
}

fn s_38(p: vec3f) -> SdfHit {
  let t39 = max(params[14].xyz, vec3f(0.0));
  let t40 = clamp(params[15].x, 0.0, min(t39.x, min(t39.y, t39.z)));
  let t41 = abs(p) - t39 + vec3f(t40);
  let t42 = sdf_hit(length(max(t41, vec3f(0.0))) + min(max(t41.x, max(t41.y, t41.z)), 0.0) - t40, p);
  return t42;
}

fn sdf_root(p: vec3f) -> SdfHit {
  let t0 = clamp(round(p * params[1].xyz), -params[2].xyz, params[2].xyz);
  let t1 = clamp(t0 + sign(p * params[1].xyz - t0), -params[2].xyz, params[2].xyz);
  let t2 = p - params[0].xyz * t0;
  let h9 = s_3(t2);
  let t10 = mix(t0, t1, vec3f(1.0, 0.0, 0.0));
  let t11 = p - params[0].xyz * t10;
  let h12 = s_3(t11);
  let t13 = sdf_min(h9, h12);
  let t14 = mix(t0, t1, vec3f(0.0, 0.0, 1.0));
  let t15 = p - params[0].xyz * t14;
  let h16 = s_3(t15);
  let t17 = sdf_min(t13, h16);
  let t18 = mix(t0, t1, vec3f(1.0, 0.0, 1.0));
  let t19 = p - params[0].xyz * t18;
  let h20 = s_3(t19);
  let t21 = sdf_min(t17, h20);
  let t22 = radians(params[9].x);
  let t23 = cos(t22 * p.y);
  let t24 = sin(t22 * p.y);
  let t25 = vec3f(t23 * p.x - t24 * p.z, p.y, t24 * p.x + t23 * p.z);
  let h31 = s_26(t25);
  let t32 = sdf_warp(h31, abs(t22), length(p.xz), max(params[12].x, 0.0));
  let t33 = sdf_min(t21, t32);
  let t34 = radians(params[13].x);
  let t35 = cos(t34 * p.x);
  let t36 = sin(t34 * p.x);
  let t37 = vec3f(t35 * p.x - t36 * p.y, t36 * p.x + t35 * p.y, p.z);
  let h43 = s_38(t37);
  let t44 = sdf_warp(h43, abs(t34), length(p.xy), max(params[16].x, 0.0));
  let t45 = sdf_min(t33, t44);
  return t45;
}

fn material_1(si: ShadeInput) -> Surface {
  let t46 = Surface(clamp(params[17].xyz, vec3f(0.0), vec3f(1.0)), clamp(params[18].x, 0.0, 1.0), clamp(params[19].x, 0.0, 1.0), max(params[21].xyz, vec3f(0.0)) * max(params[22].x, 0.0), clamp(params[20].x, 0.0, 1.0), si.N, clamp(params[23].x, 0.0, 1.0), clamp(params[24].xyz, vec3f(0.002), vec3f(1000.0)));
  return t46;
}

fn eval_material(id: u32, si: ShadeInput) -> Surface {
  switch id {
    default: { return material_1(si); }
  }
}
