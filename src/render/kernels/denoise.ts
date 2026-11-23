/*
 * The denoiser: an edge-avoiding a-trous filter, as in SVGF but without the temporal part
 * (plan 0005). It works on illumination, which is the image divided by the color the
 * surface reflects. The working buffers hold illumination in rgb and the variance of its
 * luminance in w. A negative w marks a pixel that's copied through, and left out of its
 * neighbors' sums: sky, no samples, or too bright.
 */
export const DENOISE_SHADER = `
struct Denoise {
  // x, y: size; z: pixels between taps; w: first row
  size: vec4u,
  // x: luminance above which a pixel is left alone
  opts: vec4f,
}

@group(0) @binding(0) var<uniform> den: Denoise;
@group(0) @binding(1) var<storage, read> accum: array<vec4f>;
@group(0) @binding(2) var<storage, read> guides: array<vec4f>;
@group(0) @binding(3) var<storage, read> src: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> dst: array<vec4f>;
@group(0) @binding(5) var<storage, read_write> result: array<vec2u>;

// how far a pixel may move from its noisy value, in standard errors
const LIMIT = 1.0;
const LUMINANCE_SIGMA = 2.0;

fn luminance(c: vec3f) -> f32 {
  return dot(c, vec3f(0.2126, 0.7152, 0.0722));
}

fn inside(p: vec2i) -> bool {
  return all(p >= vec2i(0)) && all(p < vec2i(den.size.xy));
}

fn index(p: vec2i) -> u32 {
  return u32(p.y) * den.size.x + u32(p.x);
}

fn color_at(i: u32) -> vec3f {
  return max(guides[i * 2u].rgb / max(accum[i].w, 1.0), vec3f(0.02));
}

// 1 / depth, 0 where only the sky was seen. Linear across the image on a plane.
fn depth_at(i: u32) -> f32 {
  return guides[i * 2u + 1u].w / max(accum[i].w, 1.0);
}

fn normal_at(i: u32) -> vec3f {
  let n = guides[i * 2u + 1u].xyz;
  let l = length(n);
  return select(vec3f(0.0), n / max(l, 1e-20), l > 1e-6);
}

fn prepared(i: u32) -> vec4f {
  let a = accum[i];
  if (a.w < 1.0) {
    return vec4f(0.0, 0.0, 0.0, -1.0);
  }
  let color = color_at(i);
  let c = a.rgb / a.w / color;
  let l = luminance(c);
  if (guides[i * 2u + 1u].w <= 0.0 || !(l <= den.opts.x)) {
    return vec4f(c, -1.0);
  }
  let g = guides[i * 2u];
  let m = luminance(a.rgb / a.w) / luminance(color);
  return vec4f(c, select(max(g.w / a.w - m * m, 0.0) / a.w, 1.0, a.w < 2.0));
}

@compute @workgroup_size(8, 8)
fn prepare(@builtin(global_invocation_id) gid: vec3u) {
  let p = vec2i(gid.xy) + vec2i(0, i32(den.size.w));
  if (inside(p)) {
    dst[index(p)] = prepared(index(p));
  }
}

fn least(a: f32, b: f32) -> f32 {
  return select(b, a, abs(a) < abs(b));
}

// The depth's change per pixel along x or y, on the side where it changes less.
fn slope(p: vec2i, o: vec2i, z: f32) -> f32 {
  var a = 1e9;
  var b = 1e9;
  if (inside(p + o)) {
    a = depth_at(index(p + o)) - z;
  }
  if (inside(p - o)) {
    b = z - depth_at(index(p - o));
  }
  return least(a, b);
}

@compute @workgroup_size(8, 8)
fn filter_pass(@builtin(global_invocation_id) gid: vec3u) {
  let p = vec2i(gid.xy) + vec2i(0, i32(den.size.w));
  if (!inside(p)) {
    return;
  }
  let i = index(p);
  let here = src[i];
  if (here.w < 0.0) {
    dst[i] = here;
    return;
  }
  var blurred = 0.0;
  var count = 0.0;
  for (var k = 0; k < 9; k++) {
    let o = vec2i(k % 3, k / 3) - 1;
    if (inside(p + o)) {
      let v = src[index(p + o)].w;
      if (v >= 0.0) {
        let w = f32((2 - abs(o.x)) * (2 - abs(o.y)));
        blurred += w * v;
        count += w;
      }
    }
  }
  let sigma = LUMINANCE_SIGMA * sqrt(blurred / count) + 1e-4;
  let l = luminance(here.rgb);
  let n = normal_at(i);
  let z = depth_at(i);
  let dz = vec2f(slope(p, vec2i(1, 0), z), slope(p, vec2i(0, 1), z));

  var kernel = array<f32, 3>(0.375, 0.25, 0.0625);
  var sum = vec3f(0.0);
  var total = 0.0;
  var variance = 0.0;
  for (var k = 0; k < 25; k++) {
    let o = vec2i(k % 5, k / 5) - 2;
    let pj = p + o * i32(den.size.z);
    if (!inside(pj)) {
      continue;
    }
    let j = index(pj);
    let s = src[j];
    if (s.w < 0.0) {
      continue;
    }
    var w = kernel[abs(o.x)] * kernel[abs(o.y)];
    if (j != i) {
      let change = dz * vec2f(o * i32(den.size.z));
      let off = abs(depth_at(j) - (z + change.x + change.y)) / (0.01 * z + 0.1 * (abs(change.x) + abs(change.y)));
      w *= pow(max(dot(n, normal_at(j)), 0.0), 64.0) * exp(-off - abs(luminance(s.rgb) - l) / sigma);
    }
    sum += w * s.rgb;
    variance += w * w * s.w;
    total += w;
  }
  dst[i] = vec4f(sum / total, variance / (total * total));
}

// The filtered image times the surface color, kept near the noisy one.
@compute @workgroup_size(8, 8)
fn finish(@builtin(global_invocation_id) gid: vec3u) {
  let p = vec2i(gid.xy) + vec2i(0, i32(den.size.w));
  if (!inside(p)) {
    return;
  }
  let i = index(p);
  let s = src[i];
  var c = s.rgb;
  if (s.w >= 0.0) {
    var blurred = 0.0;
    var count = 0.0;
    for (var k = 0; k < 9; k++) {
      let o = vec2i(k % 3, k / 3) - 1;
      if (inside(p + o)) {
        let v = prepared(index(p + o)).w;
        if (v >= 0.0) {
          let w = f32((2 - abs(o.x)) * (2 - abs(o.y)));
          blurred += w * v;
          count += w;
        }
      }
    }
    let noisy = prepared(i).rgb;
    let m = vec3f(LIMIT * sqrt(blurred / count));
    c = noisy + clamp(c - noisy, -m, m);
  }
  c = min(c * color_at(i), vec3f(65000.0));
  result[i] = vec2u(pack2x16float(c.rg), pack2x16float(vec2f(c.b, 0.0)));
}
`;

/** Size of Denoise in bytes. */
export const DENOISE_BYTES = 32;
