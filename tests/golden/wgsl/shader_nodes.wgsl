const LOCAL_JACOBIAN = false;
const SUBSURFACE = true;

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

fn noise_gradient(p0: vec3f, detail: f32, roughness: f32, lacunarity: f32) -> f32 {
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
      sum += amp * w.x * w.y * w.z * dot(noise_signed(noise_hash(c + vec3i(o))), f - corner);
    }
    total += amp;
    amp *= gain;
    freq *= lac;
  }
  return 0.5 + 0.5 * 1.6 * sum / total;
}

fn noise_value(p0: vec3f, detail: f32, roughness: f32, lacunarity: f32) -> f32 {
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
      sum += amp * w.x * w.y * w.z * noise_signed(noise_hash(c + vec3i(o))).x;
    }
    total += amp;
    amp *= gain;
    freq *= lac;
  }
  return 0.5 + 0.5 * 1.0 * sum / total;
}
fn sdf_root(p: vec3f) -> SdfHit {
  return sdf_empty(p);
}

fn material_1(si: ShadeInput) -> Surface {
  let t0 = clamp(noise_value(si.Plocal * params[3].x, params[0].x, params[1].x, params[2].x), 0.0, 1.0);
  let t1 = clamp(noise_gradient(si.Plocal * params[8].x, params[5].x, params[6].x, params[7].x), 0.0, 1.0);
  let t2 = Surface(clamp(params[4].xyz, vec3f(0.0), vec3f(1.0)), clamp(t1, 0.0, 1.0), clamp(params[9].x, 0.0, 1.0), max(params[11].xyz, vec3f(0.0)) * max(params[12].x, 0.0), clamp(params[10].x, 0.0, 1.0), si.N, clamp(params[13].x, 0.0, 1.0), clamp(params[14].xyz, vec3f(0.002), vec3f(1000.0)));
  let t3 = Surface(vec3f(0.0), 1.0, 0.0, max(params[15].xyz, vec3f(0.0)) * max(params[16].x, 0.0), 0.0, si.N, 0.0, vec3f(0.2));
  let t4 = surface_mix(t2, t3, clamp(t0, 0.0, 1.0));
  return t4;
}

fn eval_material(id: u32, si: ShadeInput) -> Surface {
  switch id {
    default: { return material_1(si); }
  }
}
