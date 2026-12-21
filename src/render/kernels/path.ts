import { BSDF } from "./bsdf.js";
import { COMMON, ENTRY } from "./common.js";

/*
 * Random numbers: Owen-scrambled Sobol points, one independently scrambled and shuffled 2D
 * pair per use (Burley 2020, with Laine and Karras's hash).
 */
const SAMPLER = `
fn lk_hash(v: u32, seed: u32) -> u32 {
  var x = v ^ (v * 0x3d20adeau);
  x += seed;
  x *= (seed >> 16u) | 1u;
  x ^= x * 0x05526c56u;
  x ^= x * 0x53a22864u;
  return x;
}

// Sobol's second dimension, bit reversed: Pascal's triangle mod 2 times the index.
fn sobol1(n: u32) -> u32 {
  var x = n;
  x ^= x >> 16u;
  x ^= (x >> 8u) & 0x00ff00ffu;
  x ^= (x >> 4u) & 0x0f0f0f0fu;
  x ^= (x >> 2u) & 0x33333333u;
  x ^= (x >> 1u) & 0x55555555u;
  return x;
}

struct Rng {
  index: u32,
  state: u32,
  // the pixel's blue noise offsets, added to every point when frame.limits.z is 1
  blue: vec2f,
  // how many pairs have been drawn, the same for every pixel
  uses: u32,
}

// the tile's ranks, two to a word; see blue_noise.ts
fn blue_value(px: vec2u) -> f32 {
  let i = ((px.y & 63u) << 6u) | (px.x & 63u);
  let w = blue[i >> 3u][(i >> 1u) & 3u];
  return (f32((w >> ((i & 1u) << 4u)) & 0xffffu) + 0.5) / 4096.0;
}

// Morton code: the bits of x at the even places, of y at the odd ones.
fn spread_bits(v: u32) -> u32 {
  var x = v & 0xffffu;
  x = (x | (x << 8u)) & 0x00ff00ffu;
  x = (x | (x << 4u)) & 0x0f0f0f0fu;
  x = (x | (x << 2u)) & 0x33333333u;
  x = (x | (x << 1u)) & 0x55555555u;
  return x;
}

// The digit x (0 to 3) under the p-th of the 24 permutations of 0 to 3, decoded as a Lehmer code.
fn permute4(x: u32, p: u32) -> u32 {
  var rest = array<u32, 4>(0u, 1u, 2u, 3u);
  var out = array<u32, 4>(0u, 0u, 0u, 0u);
  var code = p;
  var f = 6u;
  for (var n = 0u; n < 4u; n++) {
    let i = code / f;
    code = code % f;
    out[n] = rest[i];
    for (var j = i; j < 3u; j++) {
      rest[j] = rest[j + 1u];
    }
    f = max(f / (3u - n), 1u);
  }
  return out[x];
}

// A base 4 Owen scramble of a Morton code of "pairs" digits: each digit is permuted by a
// permutation picked by the digits above it, which shuffles the quadrants at every scale.
fn owen4(m: u32, pairs: u32, seed: u32) -> u32 {
  var out = 0u;
  for (var i = pairs; i > 0u; i--) {
    let d = i - 1u;
    let above = select(0u, m >> (2u * i), i < 16u);
    let h = pcg(above ^ pcg(seed ^ (d * 0x9e3779b9u)));
    out |= permute4((m >> (2u * d)) & 3u, h % 24u) << (2u * d);
  }
  return out;
}

// Without blue noise each pixel has its own seed. With the rotation, they all share one, and
// the blue noise rotates the points that it makes (see rnd2).
fn rng_init(px: vec2u, round: u32) -> Rng {
  let epoch = pcg(frame.misc.x);
  if (frame.limits.z == 2u) {
    // Each pixel owns a block of 2^limits.w consecutive points of one sequence, in shuffled
    // Z-order. Every pixel shares the state, so that the scrambles of the points match.
    let log2spp = frame.limits.w;
    let k = min(10u, (32u - log2spp) / 2u);
    let tile = px >> vec2u(k);
    let local = px & vec2u((1u << k) - 1u);
    let order = owen4(spread_bits(local.x) | (spread_bits(local.y) << 1u), k, pcg(tile.x ^ pcg(tile.y ^ epoch ^ 0x2545f491u)));
    return Rng((order << log2spp) + round, pcg(epoch ^ 0x85ebca6bu), vec2f(0.0), 0u);
  }
  if (frame.limits.z == 1u) {
    let blue = vec2f(blue_value(px), blue_value(px + vec2u(32u, 17u)));
    return Rng(round, pcg(epoch ^ 0x85ebca6bu), blue, 0u);
  }
  return Rng(round, pcg(px.x ^ pcg(px.y ^ epoch)), vec2f(0.0), 0u);
}

// A Cranley-Patterson rotation by the pixel's blue noise, plus an amount that depends only on
// which use this is, the same for every pixel, so that the dimensions stay independent.
fn rnd2(r: ptr<function, Rng>) -> vec2f {
  let a = pcg((*r).state);
  let b = pcg(a);
  let c = pcg(b);
  (*r).state = c;
  let index = reverseBits(lk_hash(reverseBits((*r).index), a));
  let u = reverseBits(lk_hash(index, b));
  let v = reverseBits(lk_hash(sobol1(index), c));
  var p = vec2f(f32(u >> 8u), f32(v >> 8u)) / 16777216.0;
  if (frame.limits.z == 1u) {
    let h = pcg(frame.misc.x ^ pcg((*r).uses * 0x9e3779b9u));
    p = fract(p + (*r).blue + vec2f(f32(h >> 8u), f32(pcg(h) >> 8u)) / 16777216.0);
  }
  (*r).uses += 1u;
  return p;
}
`;

/*
 * The path tracer. Like the preview, it calls sdf_root from one place: a loop that makes one
 * evaluation per iteration, in the ray, normal or shadow ray phase. eval_material is called
 * from one place as well, when a normal phase ends. Design: docs/plans/0005.
 */
const TRACE = `
// tools/path_check.mjs turns these off one at a time
const SUN_BY_LIGHT = true;
const SUN_BY_CHANCE = true;

const SAMPLE_MAX = 3e38;
// the sun's disk seen by the camera, clamped so that its edge antialiases
const DIRECT_MAX = 64.0;
// a reflection is at least this times as rough as the roughest bounce before it
const WIDEN = 0.5;
const ROULETTE_DEPTH = 3u;
// Later rays start close to a surface and may run along it, so they get more steps. They
// also step further than the distance, as long as the two spheres still touch.
const LATER_MARCH = 384u;
const RELAX = 1.6;
// distances kept from surfaces along the path, as a share of the camera ray's length
const NEAR_HIT = 4e-5;
const NEAR_NORMAL = 4e-4;

const PH_RAY = 0u;
const PH_NORMAL = 1u;
const PH_SHADOW = 2u;

// The clamp setting applies to light that scattered at least twice.
fn limit_light(c: vec3f, scatterings: u32) -> vec3f {
  if (scatterings == 0u) {
    return min(c, vec3f(DIRECT_MAX));
  }
  if (scatterings == 1u || frame.pt.y <= 0.0) {
    return c;
  }
  return c * min(1.0, frame.pt.y / max(max(c.r, max(c.g, c.b)), 1e-9));
}

fn power_weight(a: f32, b: f32) -> f32 {
  return a * a / (a * a + b * b);
}

fn finite_surface(s: Surface) -> bool {
  return finite3(s.base_color) && finite3(s.emission) && finite3(vec3f(s.roughness, s.metallic, s.specular));
}

fn trace_sample(px: vec2u, round: u32) -> Sample {
  let size = vec2f(f32(frame.region.y), f32(frame.region.z));
  var rng = rng_init(px, round);
  let uv = (vec2f(px) + rnd2(&rng)) / size * 2.0 - 1.0;
  var ro = frame.eye.xyz;
  var rd = normalize(frame.forward.xyz + uv.x * frame.right.xyz - uv.y * frame.up.xyz);
  let cone = frame.eye.w;
  // length along the camera's axis, per unit along the ray
  let axial = dot(rd, frame.forward.xyz);

  let max_depth = u32(frame.pt.x);
  let sun_on = dot(frame.sun_color.rgb, vec3f(1.0)) > 0.0;
  let sun_k = frame.pt.w;
  let sun_pdf = 1.0 / (2.0 * PI * sun_k);
  let sun_rad = sun_radiance();
  let sun_frame = onb(frame.sun_dir.xyz);

  var light = vec3f(0.0);
  var through = vec3f(1.0);
  // the sun's light at the current vertex, added if the shadow ray gets through
  var pending = vec3f(0.0);
  // density the current ray was sampled with, unused for the camera ray
  var ray_pdf = 0.0;
  var min_rough = 0.0;
  // scatterings so far
  var depth = 0u;
  // the path goes on after the shadow ray
  var alive = true;
  var next_rd = rd;
  var sun_rd = rd;
  var leave = ro;

  var phase = PH_RAY;
  var i = 0u;
  var t = 0.0;
  var q = ro;
  var P = ro;
  var N = vec3f(0.0);
  var spacing = 1e-4;
  var mat = 0u;
  var plocal = vec3f(0.0);
  // the camera ray's length
  var first = 0.0;
  var hit_ceiling = 1e20;
  // the last distance, the step it made, and the steps' ratio to the distances
  var last_d = 0.0;
  var step_len = 0.0;
  var ratio = 0.9;
  var iters = 0u;

  var g_color = vec3f(1.0);
  var g_normal = vec3f(0.0);
  var g_depth = 0.0;
  var g_length = 0.0;
  var g_done = false;
  var jsum = mat3x3f();
  var jmean = vec3f(0.0);
  var jsame = true;
  var jmin = 1e30;

  for (var n = 0u; n < frame.limits.x; n++) {
    let h = sdf_root(q);
    let d = h.d;
    iters++;

    if (phase != PH_NORMAL) {
      let camera = phase == PH_RAY && depth == 0u;
      if (i == 0u && !camera) {
        // shapes whose distances are scaled down would be hit at once otherwise
        hit_ceiling = max(0.25 * d, 1e-6);
        ratio = RELAX;
        last_d = 0.0;
        step_len = 0.0;
      }
      let near = select(min(max(2e-5, NEAR_HIT * first), hit_ceiling), max(1e-4, 0.5 * cone * t), camera);
      var stop = false;
      var hit = false;
      if (ratio > 1.0 && last_d + d < step_len) {
        // stepped too far: take the safe step instead, and only safe ones from here
        t += 0.9 * last_d - step_len;
        step_len = 0.0;
        ratio = 0.9;
        i++;
      } else if (d < near) {
        hit = true;
        stop = true;
      } else {
        last_d = d;
        step_len = ratio * d;
        t += step_len;
        i++;
        if (t > FAR) {
          stop = true;
        } else if (i >= select(LATER_MARCH, MAX_MARCH, camera)) {
          // Out of steps. For the camera as in the preview; later rays count as blocked.
          hit = !camera || d < 0.002 * t;
          stop = true;
        }
      }
      if (stop) {
        if (phase == PH_SHADOW) {
          if (!hit) {
            light += pending;
          }
          if (!alive) {
            break;
          }
          ro = leave;
          rd = next_rd;
          t = 0.0;
          i = 0u;
          phase = PH_RAY;
        } else if (!hit) {
          var c = sky_gradient(rd);
          if (sun_on && in_sun(rd) && (SUN_BY_CHANCE || camera)) {
            c += sun_rad * select(1.0, power_weight(ray_pdf, sun_pdf), SUN_BY_LIGHT && !camera);
          }
          light += limit_light(through * c, depth);
          break;
        } else if (!camera && (t < 1e-5 || i >= LATER_MARCH)) {
          break;
        } else {
          // the point just evaluated: an out-of-steps hit has already moved t, but plocal is from q
          P = q;
          mat = h.mat;
          plocal = h.plocal;
          if (camera) {
            first = t;
          }
          spacing = select(max(1e-4, NEAR_NORMAL * first), max(1e-4, cone * t), camera);
          N = vec3f(0.0);
          jsum = mat3x3f();
          jmean = vec3f(0.0);
          jsame = true;
          jmin = 1e30;
          i = 0u;
          phase = PH_NORMAL;
        }
      }
    } else {
      N += tet(i) * d;
      if (LOCAL_JACOBIAN) {
        let dl = h.plocal - plocal;
        let tt = tet(i);
        jsum += mat3x3f(dl * tt.x, dl * tt.y, dl * tt.z);
        jmean += dl;
        jmin = min(jmin, dot(dl, dl));
        jsame = jsame && h.mat == mat;
      }
      i++;
      if (i >= 4u) {
        let nl = length(N);
        let V = -rd;
        N = face_viewer(select(V, N / max(nl, 1e-30), nl > 1e-20), V);
        var J = mat3x3f();
        if (LOCAL_JACOBIAN) {
          J = local_jacobian(jsum, jmean, jmin, spacing, jsame);
        }
        let s = eval_material(mat, ShadeInput(P, plocal, N, V, J));
        if (!finite_surface(s)) {
          break;
        }
        let emission = max(s.emission, vec3f(0.0));
        light += limit_light(through * emission, depth);
        if (depth >= max_depth) {
          break;
        }

        // the BSDF works in the shading normal's frame; offsets and the guide keep N
        let Ns = face_viewer(shading_normal(s.normal, N), V);
        let m = onb(Ns);
        let vl = V * m;
        let v = vec3f(vl.xy, max(vl.z, 1e-4));
        let b = bsdf_make(s, v.z, min_rough);
        if (!g_done) {
          // the guides see through smooth metals, to what they reflect
          g_color *= clamp(b.albedo + emission, vec3f(0.02), vec3f(1.0));
          g_normal = N;
          g_length += t;
          g_depth = 1.0 / max(g_length * axial, 1e-3);
          g_done = s.metallic < 0.5 || s.roughness > 0.2;
        }
        let u_sun = rnd2(&rng);
        let u_dir = rnd2(&rng);
        let u_pick = rnd2(&rng);

        pending = vec3f(0.0);
        if (sun_on && SUN_BY_LIGHT) {
          let uk = u_sun.x * sun_k;
          let sn = sqrt(max(uk * (2.0 - uk), 0.0));
          let phi = 2.0 * PI * u_sun.y;
          sun_rd = sun_frame * vec3f(sn * cos(phi), sn * sin(phi), 1.0 - uk);
          let e = bsdf_eval(b, v, sun_rd * m);
          let w = select(1.0, power_weight(sun_pdf, e.pdf), SUN_BY_CHANCE);
          // sun from below the real surface is blocked, whatever the shading normal says
          let above = select(0.0, 1.0, dot(sun_rd, N) > 0.0);
          pending = limit_light(through * e.f * sun_rad * (above * w / sun_pdf), depth + 1u);
        }

        let l = bsdf_sample(b, v, u_dir, u_pick.x);
        let e = bsdf_eval(b, v, l);
        alive = e.pdf > 0.0;
        if (alive) {
          through *= e.f / e.pdf;
          ray_pdf = e.pdf;
          min_rough = max(min_rough, WIDEN * select(1.0, sqrt(b.alpha), u_pick.x < b.p_spec));
          next_rd = normalize(m * l);
          let strongest = max(through.r, max(through.g, through.b));
          // a direction below the real surface would leak light through it, so the path ends
          alive = strongest > 0.0 && dot(next_rd, N) > 0.0;
          if (depth >= ROULETTE_DEPTH) {
            let survival = clamp(strongest, 0.05, 0.95);
            alive = alive && u_pick.y < survival;
            through /= survival;
          }
        }

        leave = P + N * (2.0 * max(1e-4, NEAR_NORMAL * first));
        depth++;
        t = 0.0;
        i = 0u;
        ro = leave;
        if (any(pending > vec3f(0.0))) {
          phase = PH_SHADOW;
        } else if (alive) {
          phase = PH_RAY;
          rd = next_rd;
        } else {
          break;
        }
      }
    }

    if (phase == PH_RAY) {
      q = ro + rd * t;
    } else if (phase == PH_SHADOW) {
      q = ro + sun_rd * t;
    } else {
      q = P + tet(i) * spacing;
    }
  }
  return Sample(light, iters, g_color, g_depth, g_normal);
}
`;

export const PATH_KERNEL = `${COMMON}${BSDF}${SAMPLER}${TRACE}${ENTRY}`;
