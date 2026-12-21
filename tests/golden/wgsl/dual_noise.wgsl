const LOCAL_JACOBIAN = true;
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
  let near = d;
  if (h >= 0.5) {
    return SdfHit(d, near, a.mat, a.plocal);
  }
  return SdfHit(d, near, b.mat, b.plocal);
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
  return sdf_neg(b);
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

fn d3_add(a: D3, b: D3) -> D3 {
  let x = a.v;
  let y = b.v;
  let v = x + y;
  let g0 = vec3f(1.0);
  let g1 = vec3f(1.0);
  return D3(v, mat3x3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d3_mul(a: D3, b: D3) -> D3 {
  let x = a.v;
  let y = b.v;
  let v = x * y;
  let g0 = y;
  let g1 = x;
  return D3(v, mat3x3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d3_splat(a: D1) -> D3 {
  return D3(vec3f(a.v), mat3x3f(vec3f(a.d[0]), vec3f(a.d[1]), vec3f(a.d[2])));
}
struct D1 {
  v: f32,
  d: vec3f,
}
struct D3 {
  v: vec3f,
  d: mat3x3f,
}
// Gradients that overflowed (a product with an infinite value, a huge quotient) become 0.
fn d_finite3(g: vec3f) -> vec3f {
  let e = bitcast<vec3u>(g) & vec3u(0x7f800000u);
  return select(vec3f(0.0), g, e != vec3u(0x7f800000u));
}

fn nb_gradient_g(q: vec3f) -> NoiseSample {
  let b = floor(q);
  let c = vec3i(b);
  let f = q - b;
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  var s = 0.0;
  var g = vec3f(0.0);
  for (var k = 0u; k < 8u; k++) {
    let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
    let corner = vec3f(o);
    let w = mix(1.0 - u, u, corner);
    let dw = du * (corner * 2.0 - 1.0);
    let r = noise_signed(noise_hash(c + vec3i(o)));
    let a = dot(r, f - corner);
    let ww = w.x * w.y * w.z;
    s += ww * a;
    g += a * vec3f(dw.x * w.y * w.z, w.x * dw.y * w.z, w.x * w.y * dw.z);
    g += ww * r;
  }
  return NoiseSample(1.6 * s, 1.6 * g);
}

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
}

fn noise_gradient_fbm_grad(p0: vec3f, detail: f32, roughness: f32, lacunarity: f32) -> NoiseSample {
  let octaves = u32(clamp(detail, 1.0, 8.0));
  let gain = clamp(roughness, 0.0, 1.0);
  let lac = clamp(lacunarity, 1.0, 8.0);
  var freq = 1.0;
  var amp = 1.0;
  var total = 0.0;
  var sum = 0.0;
  var g = vec3f(0.0);
  for (var i = 0u; i < octaves; i++) {
    let q0 = p0 * freq + vec3f(17.137, 31.711, 47.293) * f32(i + 1u);
    let n = nb_gradient_g(clamp(q0, vec3f(-1e9), vec3f(1e9)));
    sum += amp * n.v;
    g += amp * freq * n.g;
    total += amp;
    amp *= gain;
    freq *= lac;
  }
  return NoiseSample(sum / total, g / total);
}

struct NoiseSample {
  v: f32,
  g: vec3f,
}
fn sdf_root(p: vec3f) -> SdfHit {
  return sdf_empty(p);
}

fn material_1(si: ShadeInput) -> Surface {
  let t0 = si.N;
  let t1 = D3(si.Plocal, si.J);
  let t2 = d3_mul(t1, d3_splat(D1(params[10].x, vec3f())));
  let t3 = noise_gradient_fbm_grad(t2.v + vec3f(0.0), params[11].x, 0.5, 2.0);
  let t4 = D1(t3.v, t3.g * t2.d);
  let t5 = noise_gradient_fbm_grad(t2.v + vec3f(57.31, 11.97, 83.13), params[11].x, 0.5, 2.0);
  let t6 = D1(t5.v, t5.g * t2.d);
  let t7 = noise_gradient_fbm_grad(t2.v + vec3f(29.71, 91.37, 7.53), params[11].x, 0.5, 2.0);
  let t8 = D1(t7.v, t7.g * t2.d);
  let t9 = D3(vec3f(t4.v, t6.v, t8.v), mat3x3f(vec3f(t4.d[0], t6.d[0], t8.d[0]), vec3f(t4.d[1], t6.d[1], t8.d[1]), vec3f(t4.d[2], t6.d[2], t8.d[2])));
  let t10 = D3(si.P, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0));
  let t11 = t10;
  let t12 = D1(t11.v.x, vec3f(t11.d[0].x, t11.d[1].x, t11.d[2].x));
  let t13 = D1(t11.v.y, vec3f(t11.d[0].y, t11.d[1].y, t11.d[2].y));
  let t14 = D1(t11.v.z, vec3f(t11.d[0].z, t11.d[1].z, t11.d[2].z));
  let t15 = d3_add(t1, d3_mul(d3_splat(t13), t9));
  let t16 = t15;
  let t17 = d3_mul(t16, d3_splat(D1(params[12].x, vec3f())));
  let t18 = noise_gradient_fbm_grad(t17.v, params[7].x, params[8].x, params[9].x);
  let t19 = D1(t18.v, t18.g * t17.d);
  let t20 = 0.5 + 0.5 * t19.v;
  let t21 = D1(clamp(t20, 0.0, 1.0), select(vec3f(0.0), 0.5 * t19.d, t20 > 0.0 && t20 < 1.0));
  let t22 = params[6].x * d_finite3(t21.d);
  let t23 = xm_normalize3(mix(t0, xm_normalize3(t0 - (t22 - dot(t22, t0) * t0)), clamp(params[13].x, 0.0, 1.0)));
  let t24 = Surface(clamp(params[0].xyz, vec3f(0.0), vec3f(1.0)), clamp(params[1].x, 0.0, 1.0), clamp(params[2].x, 0.0, 1.0), max(params[4].xyz, vec3f(0.0)) * max(params[5].x, 0.0), clamp(params[3].x, 0.0, 1.0), t23, clamp(params[14].x, 0.0, 1.0), clamp(params[15].xyz, vec3f(0.002), vec3f(1000.0)));
  return t24;
}

fn eval_material(id: u32, si: ShadeInput) -> Surface {
  switch id {
    default: { return material_1(si); }
  }
}
