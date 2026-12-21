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

fn d1_abs(a: D1) -> D1 {
  let x = a.v;
  let v = abs(x);
  let g0 = sign(x);
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_acos(a: D1) -> D1 {
  let x = a.v;
  let v = acos(clamp(x, -1.0, 1.0));
  let g0 = select(0.0, -inverseSqrt(max(1.0 - x * x, 1e-12)), abs(x) < 1.0);
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_add(a: D1, b: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let v = x + y;
  let g0 = 1.0;
  let g1 = 1.0;
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d1_asin(a: D1) -> D1 {
  let x = a.v;
  let v = asin(clamp(x, -1.0, 1.0));
  let g0 = select(0.0, inverseSqrt(max(1.0 - x * x, 1e-12)), abs(x) < 1.0);
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_atan(a: D1) -> D1 {
  let x = a.v;
  let v = atan(x);
  let g0 = 1.0 / (1.0 + x * x);
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_atan2(a: D1, b: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let r = max(x * x + y * y, 1e-30);
  let v = atan2(x, y);
  let g0 = y / r;
  let g1 = -x / r;
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d1_ceil(a: D1) -> D1 {
  let x = a.v;
  let v = ceil(x);
  let g0 = 0.0;
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_clamp(a: D1, b: D1, e: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let z = e.v;
  let m = max(x, y);
  let inside = select(0.0, 1.0, m < z);
  let v = min(m, z);
  let g0 = select(0.0, 1.0, x > y) * inside;
  let g1 = select(0.0, 1.0, x <= y) * inside;
  let g2 = 1.0 - inside;
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0] + g2 * e.d[0], g0 * a.d[1] + g1 * b.d[1] + g2 * e.d[1], g0 * a.d[2] + g1 * b.d[2] + g2 * e.d[2]));
}
fn d1_cos(a: D1) -> D1 {
  let x = a.v;
  let v = cos(x);
  let g0 = -sin(x);
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_degrees(a: D1) -> D1 {
  let x = a.v;
  let v = degrees(x);
  let g0 = 57.29577951308232;
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_div(a: D1, b: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let v = x / y;
  let g0 = 1.0 / y;
  let g1 = -v / y;
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d1_exp(a: D1) -> D1 {
  let x = a.v;
  let v = exp(x);
  let g0 = v;
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_floor(a: D1) -> D1 {
  let x = a.v;
  let v = floor(x);
  let g0 = 0.0;
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_fract(a: D1) -> D1 {
  let x = a.v;
  let v = fract(x);
  let g0 = 1.0;
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_log(a: D1) -> D1 {
  let x = a.v;
  let v = log(max(x, 1e-30));
  let g0 = select(0.0, 1.0 / x, x > 1e-30);
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_max(a: D1, b: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let v = max(x, y);
  let g0 = select(0.0, 1.0, x > y);
  let g1 = 1.0 - select(0.0, 1.0, x > y);
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d1_min(a: D1, b: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let v = min(x, y);
  let g0 = select(0.0, 1.0, x < y);
  let g1 = 1.0 - select(0.0, 1.0, x < y);
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d1_mix(a: D1, b: D1, e: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let z = e.v;
  let v = mix(x, y, z);
  let g0 = 1.0 - z;
  let g1 = z;
  let g2 = y - x;
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0] + g2 * e.d[0], g0 * a.d[1] + g1 * b.d[1] + g2 * e.d[1], g0 * a.d[2] + g1 * b.d[2] + g2 * e.d[2]));
}
fn d1_mod(a: D1, b: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let v = xm_mod1(x, y);
  let g0 = select(1.0, 0.0, y == 0.0);
  let g1 = select(-floor(x / y), 0.0, y == 0.0);
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d1_mul(a: D1, b: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let v = x * y;
  let g0 = y;
  let g1 = x;
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d1_neg(a: D1) -> D1 {
  let x = a.v;
  let v = -x;
  let g0 = -1.0;
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_pow(a: D1, b: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let v = pow(abs(x), y);
  let g0 = select(y * v / x, 0.0, x == 0.0);
  let g1 = v * log(max(abs(x), 1e-30));
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d1_radians(a: D1) -> D1 {
  let x = a.v;
  let v = radians(x);
  let g0 = 0.017453292519943295;
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_select(f: D1, t: D1, cond: bool) -> D1 {
  return D1(select(f.v, t.v, cond), vec3f(select(f.d[0], t.d[0], cond), select(f.d[1], t.d[1], cond), select(f.d[2], t.d[2], cond)));
}
fn d1_sign(a: D1) -> D1 {
  let x = a.v;
  let v = sign(x);
  let g0 = 0.0;
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_sin(a: D1) -> D1 {
  let x = a.v;
  let v = sin(x);
  let g0 = cos(x);
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_smoothstep(a: D1, b: D1, e: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let z = e.v;
  let w = y - x;
  let safe = select(w, 1.0, w == 0.0);
  let tr = (z - x) / safe;
  let t = clamp(tr, 0.0, 1.0);
  let k = 6.0 * t * (1.0 - t) * select(0.0, 1.0, (tr > 0.0) & (tr < 1.0) & (w != 0.0)) / safe;
  let v = xm_smoothstep1(x, y, z);
  let g0 = k * (t - 1.0);
  let g1 = -k * t;
  let g2 = k;
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0] + g2 * e.d[0], g0 * a.d[1] + g1 * b.d[1] + g2 * e.d[1], g0 * a.d[2] + g1 * b.d[2] + g2 * e.d[2]));
}
fn d1_sqrt(a: D1) -> D1 {
  let x = a.v;
  let v = sqrt(max(x, 0.0));
  let g0 = select(0.0, 0.5 / max(v, 1e-15), x > 0.0);
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d1_step(a: D1, b: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let v = step(x, y);
  let g0 = 0.0;
  let g1 = 0.0;
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d1_sub(a: D1, b: D1) -> D1 {
  let x = a.v;
  let y = b.v;
  let v = x - y;
  let g0 = 1.0;
  let g1 = -1.0;
  return D1(v, vec3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d1_tan(a: D1) -> D1 {
  let x = a.v;
  let v = tan(x);
  let g0 = 1.0 + v * v;
  return D1(v, vec3f(g0 * a.d[0], g0 * a.d[1], g0 * a.d[2]));
}
fn d2_dot(a: D2, b: D2) -> D1 {
  return D1(dot(a.v, b.v), vec3f(dot(a.d[0], b.v) + dot(a.v, b.d[0]), dot(a.d[1], b.v) + dot(a.v, b.d[1]), dot(a.d[2], b.v) + dot(a.v, b.d[2])));
}
fn d2_length(a: D2) -> D1 {
  let l = length(a.v);
  let u = select(vec2f(0.0), a.v / l, l > 0.0);
  return D1(l, vec3f(dot(u, a.d[0]), dot(u, a.d[1]), dot(u, a.d[2])));
}
fn d2_selectv(f: D2, t: D2, cond: vec2<bool>) -> D2 {
  return D2(select(f.v, t.v, cond), mat3x2f(select(f.d[0], t.d[0], cond), select(f.d[1], t.d[1], cond), select(f.d[2], t.d[2], cond)));
}
fn d2_splat(a: D1) -> D2 {
  return D2(vec2f(a.v), mat3x2f(vec2f(a.d[0]), vec2f(a.d[1]), vec2f(a.d[2])));
}
fn d3_cross(a: D3, b: D3) -> D3 {
  return D3(cross(a.v, b.v), mat3x3f(cross(a.d[0], b.v) + cross(a.v, b.d[0]), cross(a.d[1], b.v) + cross(a.v, b.d[1]), cross(a.d[2], b.v) + cross(a.v, b.d[2])));
}
fn d3_distance(a: D3, b: D3) -> D1 {
  let r = d3_length(d3_sub(a, b));
  return D1(distance(a.v, b.v), r.d);
}
fn d3_length(a: D3) -> D1 {
  let l = length(a.v);
  let u = select(vec3f(0.0), a.v / l, l > 0.0);
  return D1(l, vec3f(dot(u, a.d[0]), dot(u, a.d[1]), dot(u, a.d[2])));
}
fn d3_splat(a: D1) -> D3 {
  return D3(vec3f(a.v), mat3x3f(vec3f(a.d[0]), vec3f(a.d[1]), vec3f(a.d[2])));
}
fn d3_sub(a: D3, b: D3) -> D3 {
  let x = a.v;
  let y = b.v;
  let v = x - y;
  let g0 = vec3f(1.0);
  let g1 = vec3f(-1.0);
  return D3(v, mat3x3f(g0 * a.d[0] + g1 * b.d[0], g0 * a.d[1] + g1 * b.d[1], g0 * a.d[2] + g1 * b.d[2]));
}
fn d4_normalize(a: D4) -> D4 {
  let q = dot(a.v, a.v);
  let s = inverseSqrt(max(q, 1e-30));
  let u = a.v * s;
  let on = q > 1e-30;
  return D4(xm_normalize4(a.v), mat3x4f(select(a.d[0] * s, s * (a.d[0] - u * dot(u, a.d[0])), on), select(a.d[1] * s, s * (a.d[1] - u * dot(u, a.d[1])), on), select(a.d[2] * s, s * (a.d[2] - u * dot(u, a.d[2])), on)));
}
struct D1 {
  v: f32,
  d: vec3f,
}
struct D2 {
  v: vec2f,
  d: mat3x2f,
}
struct D3 {
  v: vec3f,
  d: mat3x3f,
}
struct D4 {
  v: vec4f,
  d: mat3x4f,
}
// Gradients that overflowed (a product with an infinite value, a huge quotient) become 0.
fn d_finite3(g: vec3f) -> vec3f {
  let e = bitcast<vec3u>(g) & vec3u(0x7f800000u);
  return select(vec3f(0.0), g, e != vec3u(0x7f800000u));
}
fn sdf_root(p: vec3f) -> SdfHit {
  return sdf_empty(p);
}

fn material_1(si: ShadeInput) -> Surface {
  let e0_d0 = D3(si.P, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0));
  let e0_a = D1(e0_d0.v.x, vec3f(e0_d0.d[0].x, e0_d0.d[1].x, e0_d0.d[2].x));
  let e0_d1 = D3(si.P, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0));
  let e0_b = D2(e0_d1.v.yz, mat3x2f(e0_d1.d[0].yz, e0_d1.d[1].yz, e0_d1.d[2].yz));
  let e0_d2 = D3(si.P, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0));
  let e0_d3 = D1(xm_rt(1.0), vec3f());
  let e0_c = D4(vec4f(e0_d2.v, e0_d3.v), mat3x4f(vec4f(e0_d2.d[0], e0_d3.d[0]), vec4f(e0_d2.d[1], e0_d3.d[1]), vec4f(e0_d2.d[2], e0_d3.d[2])));
  let e0_s = d1_add(d1_add(d1_add(d1_add(d1_add(d1_add(d1_add(d1_add(d1_add(d1_sin(e0_a), d1_cos(e0_a)), d1_tan(e0_a)), d1_atan(e0_a)), d1_abs(e0_a)), d1_sign(e0_a)), d1_floor(e0_a)), d1_ceil(e0_a)), d1_fract(e0_a)), d1_exp(e0_a));
  let e0_s2 = d1_add(d1_add(d1_add(d1_add(d1_add(d1_radians(e0_a), d1_degrees(e0_a)), d1_asin(e0_a)), d1_acos(e0_a)), d1_sqrt(e0_a)), d1_log(e0_a));
  let e0_d4 = e0_b;
  let e0_t = d1_add(d1_add(d1_add(d1_add(d1_add(d1_atan2(e0_a, D1(e0_d4.v.x, vec3f(e0_d4.d[0].x, e0_d4.d[1].x, e0_d4.d[2].x))), d1_min(e0_a, D1(xm_rt(1.0), vec3f()))), d1_max(e0_a, D1(xm_rt(2.0), vec3f()))), d1_step(D1(xm_rt(0.5), vec3f()), e0_a)), d1_pow(e0_a, D1(xm_rt(2.0), vec3f()))), d1_mod(e0_a, D1(xm_rt(3.0), vec3f())));
  let e0_t2 = d1_add(d1_add(d1_clamp(e0_a, D1(xm_rt(0.0), vec3f()), D1(xm_rt(1.0), vec3f())), d1_mix(e0_a, D1(xm_rt(2.0), vec3f()), D1(xm_rt(0.3), vec3f()))), d1_smoothstep(D1(xm_rt(0.0), vec3f()), D1(xm_rt(1.0), vec3f()), e0_a));
  let e0_d5 = d4_normalize(e0_c);
  let e0_u = d1_sub(d1_add(d1_add(d1_add(d1_add(d1_add(d3_length(D3(si.P, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0))), d3_distance(D3(si.P, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)), D3(si.N, mat3x3f()))), d2_dot(e0_b, e0_b)), d3_length(d3_cross(D3(si.P, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)), D3(si.V, mat3x3f())))), D1(e0_d5.v.w, vec3f(e0_d5.d[0].w, e0_d5.d[1].w, e0_d5.d[2].w))), d1_mod(e0_a, D1(xm_rt(2.0), vec3f()))), d1_mul(d1_div(e0_a, D1(xm_rt(3.0), vec3f())), d1_neg(e0_a)));
  let e0_d6 = d2_selectv(e0_b, d2_splat(D1(xm_rt(1.0), vec3f())), (e0_b.v > d2_splat(D1(xm_rt(0.0), vec3f())).v));
  let e0_w = d1_add(D1(e0_d6.v.x, vec3f(e0_d6.d[0].x, e0_d6.d[1].x, e0_d6.d[2].x)), d1_select(e0_a, D1(xm_rt(2.0), vec3f()), ((e0_a.v > D1(xm_rt(1.0), vec3f()).v) && (e0_u.v < D1(xm_rt(3.0), vec3f()).v))));
  let e0_d7 = e0_c;
  let e0_d8 = d3_splat(e0_a);
  let e0_d9 = e0_b;
  let e0_d10 = e0_a;
  let e0_d11 = D3(vec3f(e0_d9.v, e0_d10.v), mat3x3f(vec3f(e0_d9.d[0], e0_d10.d[0]), vec3f(e0_d9.d[1], e0_d10.d[1]), vec3f(e0_d9.d[2], e0_d10.d[2])));
  let t1 = d1_add(d1_add(d1_add(d1_add(d1_add(d1_add(d1_add(d1_add(d1_add(e0_s, e0_s2), e0_t), e0_t2), e0_u), e0_w), d2_length(D2(e0_d7.v.xy, mat3x2f(e0_d7.d[0].xy, e0_d7.d[1].xy, e0_d7.d[2].xy)))), D1(e0_d8.v.y, vec3f(e0_d8.d[0].y, e0_d8.d[1].y, e0_d8.d[2].y))), D1(e0_d11.v.z, vec3f(e0_d11.d[0].z, e0_d11.d[1].z, e0_d11.d[2].z))), d3_length(D3(si.Plocal, si.J)));
  let t2 = d_finite3(t1.d);
  let t3 = Surface(clamp(t2, vec3f(0.0), vec3f(1.0)), clamp(params[0].x, 0.0, 1.0), clamp(params[1].x, 0.0, 1.0), max(params[3].xyz, vec3f(0.0)) * max(params[4].x, 0.0), clamp(params[2].x, 0.0, 1.0), si.N, clamp(params[5].x, 0.0, 1.0), clamp(params[6].xyz, vec3f(0.002), vec3f(1000.0)));
  return t3;
}

fn eval_material(id: u32, si: ShadeInput) -> Surface {
  switch id {
    default: { return material_1(si); }
  }
}
