import { MAX_MARCH } from "../schedule_model.js";

/**
 * What both trace kernels share. The kernel that follows must declare SAMPLE_MAX and
 * trace_sample. ENTRY, after it, has the entry point.
 */
export const COMMON = `
const PI = 3.14159265;
const FAR = 200.0;
const MAX_MARCH = ${MAX_MARCH}u;

var<workgroup> wg_iters: atomic<u32>;

struct Sample {
  color: vec3f,
  iters: u32,
  // what the denoiser needs, written only when frame.pt.z is set
  guide_color: vec3f,
  guide_depth: f32,
  guide_normal: vec3f,
}

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

// The corners of a tetrahedron, for four-tap normals.
fn tet(i: u32) -> vec3f {
  switch i {
    case 0u: { return vec3f(1.0, -1.0, -1.0); }
    case 1u: { return vec3f(-1.0, -1.0, 1.0); }
    case 2u: { return vec3f(-1.0, 1.0, -1.0); }
    default: { return vec3f(1.0, 1.0, 1.0); }
  }
}

// A rotation whose third column is n; v * onb(n) is v in n's frame.
fn onb(n: vec3f) -> mat3x3f {
  let s = select(-1.0, 1.0, n.z >= 0.0);
  let a = -1.0 / (s + n.z);
  let b = n.x * n.y * a;
  return mat3x3f(vec3f(1.0 + s * n.x * n.x * a, s * b, -s * n.x), vec3f(b, s + n.y * n.y * a, -n.y), n);
}

// Bends a normal that faces away from the viewer until it just faces it.
fn face_viewer(n: vec3f, v: vec3f) -> vec3f {
  let nv = dot(n, v);
  return select(n, normalize(n + v * (1e-3 - nv)), nv < 1e-3);
}

fn sky_gradient(rd: vec3f) -> vec3f {
  let y = clamp(rd.y, -1.0, 1.0);
  return frame.sky.rgb * select(mix(1.0, 0.25, min(-y * 3.0, 1.0)), mix(1.0, 0.7, y), y >= 0.0);
}

// The sine from a cross product, since the cosine of a small angle has no precision left.
fn in_sun(rd: vec3f) -> bool {
  let x = cross(rd, frame.sun_dir.xyz);
  return dot(x, x) < frame.sun_color.w && dot(rd, frame.sun_dir.xyz) > 0.0;
}

// A white surface facing the sun reflects radiance equal to the sun's strength, so its
// irradiance is pi times that, spread over the disk's projected solid angle of pi sin^2.
fn sun_radiance() -> vec3f {
  return frame.sun_color.rgb / frame.sun_color.w;
}

fn heat(x: f32) -> vec3f {
  let t = clamp(x, 0.0, 1.0);
  return clamp(vec3f(1.5 - abs(4.0 * t - 3.0), 1.5 - abs(4.0 * t - 2.0), 1.5 - abs(4.0 * t - 1.0)), vec3f(0.0), vec3f(1.0));
}

// WGSL lets the compiler assume there are no NaNs, so test the exponent bits instead.
fn finite3(c: vec3f) -> bool {
  let e = bitcast<vec3u>(c) & vec3u(0x7f800000u);
  return all(e != vec3u(0x7f800000u));
}

fn luminance(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

// A material's shading normal made safe: unit length, the geometric normal n where it's zero
// or not finite, and reflected into n's hemisphere.
fn shading_normal(ns: vec3f, n: vec3f) -> vec3f {
  let l2 = dot(ns, ns);
  if (!finite3(ns) || !(l2 > 1e-12) || l2 > 1e30) {
    return n;
  }
  let u = ns * inverseSqrt(l2);
  let c = dot(u, n);
  return select(u, u - 2.0 * c * n, c < 0.0);
}

// The local point's Jacobian from the four normal taps P + eps t_i, with dl_i = plocal_i -
// plocal. Column k of sum is Σ t_i[k] dl_i, mean_d is Σ dl_i, and min2 the smallest |dl_i|².
// Since Σ t_i = 0, a smooth plocal makes Σ dl_i vanish to second order. A seam (a Repeat edge,
// another operand) that some taps cross moves it by a quarter jump per tap, while the taps on
// P's side keep a small dl, so the test is against the smallest, which a jump can't inflate.
// When J is rejected it's 0, which drops the bump there. See plan 0008, Step 2 revisions.
fn local_jacobian(sum: mat3x3f, mean_d: vec3f, min2: f32, eps: f32, same_mat: bool) -> mat3x3f {
  let J = sum * (1.0 / (4.0 * eps));
  if (!same_mat || dot(mean_d, mean_d) * 0.0625 > 4.0 * min2 || !finite3(J[0] + J[1] + J[2])) {
    return mat3x3f();
  }
  return J;
}
`;

export const ENTRY = `
@compute @workgroup_size(8, 8)
fn trace(
  @builtin(global_invocation_id) gid: vec3u,
  @builtin(workgroup_id) wid: vec3u,
  @builtin(local_invocation_index) lidx: u32,
) {
  let tile = tiles[wid.z];
  if (lidx == 0u) {
    atomicStore(&wg_iters, 0u);
    tile_epoch[tile.w] = frame.misc.x;
  }
  workgroupBarrier();

  let px = tile.xy + gid.xy;
  let w = frame.region.y;
  if (px.x < w && px.y < frame.region.z) {
    let s = trace_sample(px, tile.z);
    atomicAdd(&wg_iters, s.iters);
    let ok = finite3(s.color);
    let c = vec4f(clamp(s.color, vec3f(0.0), vec3f(SAMPLE_MAX)), 1.0);
    let pixel = px.y * w + px.x;
    let idx = frame.region.x + pixel;
    // a tile's first round overwrites whatever an earlier reset left, so nothing is cleared
    if (tile.z == 0u) {
      accum[idx] = select(vec4f(0.0), c, ok);
    } else if (ok) {
      accum[idx] += c;
    }
    if (frame.pt.z > 0.0) {
      let l = luminance(c.rgb) / luminance(s.guide_color);
      let g0 = vec4f(s.guide_color, l * l);
      let g1 = vec4f(s.guide_normal, s.guide_depth);
      if (tile.z == 0u) {
        guides[pixel * 2u] = select(vec4f(0.0), g0, ok);
        guides[pixel * 2u + 1u] = select(vec4f(0.0), g1, ok);
      } else if (ok) {
        guides[pixel * 2u] += g0;
        guides[pixel * 2u + 1u] += g1;
      }
    }
  }

  workgroupBarrier();
  if (lidx == 0u) {
    atomicAdd(&stats[0], atomicLoad(&wg_iters));
  }
}
`;
