struct SdfHit {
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
}

fn sdf_empty(p: vec3f) -> SdfHit {
  return SdfHit(1e10, 0u, p);
}

fn surface_default() -> Surface {
  return Surface(vec3f(0.8), 0.5, 0.0, vec3f(0.0));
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
  let t6 = SdfHit(length(p) - params[8].x, 0u, p);
  return t6;
}

fn s_3(p: vec3f) -> SdfHit {
  let t4 = (mat3x3f(params[3].xyz, params[4].xyz, params[5].xyz) * (p - params[7].xyz)) * params[6].xyz;
  let h7 = s_5(t4);
  let t8 = SdfHit(h7.d * params[6].w, h7.mat, h7.plocal);
  return t8;
}

fn s_26(p: vec3f) -> SdfHit {
  let t27 = max(params[10].xyz, vec3f(0.0));
  let t28 = clamp(params[11].x, 0.0, min(t27.x, min(t27.y, t27.z)));
  let t29 = abs(p) - t27 + vec3f(t28);
  let t30 = SdfHit(length(max(t29, vec3f(0.0))) + min(max(t29.x, max(t29.y, t29.z)), 0.0) - t28, 0u, p);
  return t30;
}

fn s_39(p: vec3f) -> SdfHit {
  let t40 = max(params[13].xyz, vec3f(0.0));
  let t41 = clamp(params[14].x, 0.0, min(t40.x, min(t40.y, t40.z)));
  let t42 = abs(p) - t40 + vec3f(t41);
  let t43 = SdfHit(length(max(t42, vec3f(0.0))) + min(max(t42.x, max(t42.y, t42.z)), 0.0) - t41, 0u, p);
  return t43;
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
  let t32 = abs(t22) * (length(p.xz) + abs(h31.d)) * 0.5;
  let t33 = SdfHit(h31.d / (t32 + sqrt(1.0 + t32 * t32)), h31.mat, h31.plocal);
  let t34 = sdf_min(t21, t33);
  let t35 = radians(params[12].x);
  let t36 = cos(t35 * p.x);
  let t37 = sin(t35 * p.x);
  let t38 = vec3f(t36 * p.x - t37 * p.y, t37 * p.x + t36 * p.y, p.z);
  let h44 = s_39(t38);
  let t45 = 1.0 + abs(t35) * (length(p.xy) + abs(h44.d));
  let t46 = SdfHit(h44.d / t45, h44.mat, h44.plocal);
  let t47 = sdf_min(t34, t46);
  return t47;
}

fn material_1(si: ShadeInput) -> Surface {
  let t48 = Surface(clamp(params[15].xyz, vec3f(0.0), vec3f(1.0)), clamp(params[16].x, 0.0, 1.0), clamp(params[17].x, 0.0, 1.0), max(params[18].xyz, vec3f(0.0)));
  return t48;
}

fn eval_material(id: u32, si: ShadeInput) -> Surface {
  switch id {
    default: { return material_1(si); }
  }
}
