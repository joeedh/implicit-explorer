import { AO_TAPS, MAX_ITERATIONS, MAX_MARCH, MAX_SHADOW } from "../schedule_model.js";

/*
 * The preview trace kernel. The scene's sdf_root is called from exactly one place, the
 * loop below, which steps through march, normal, shadow and AO phases one evaluation at a
 * time. Backends inline every call site, so this keeps compile time to one copy of the
 * scene: four separate loops compiled 3.7 to 4.6 times slower (plan 0003, Measurements).
 * eval_material, after the loop, is the only other call into generated code.
 */
export const PREVIEW_KERNEL = `
const PI = 3.14159265;
const MAX_MARCH = ${MAX_MARCH}u;
const MAX_SHADOW = ${MAX_SHADOW}u;
const AO_TAPS = ${AO_TAPS}u;
const MAX_ITER = ${MAX_ITERATIONS}u;
const FAR = 200.0;

const PH_MARCH = 0u;
const PH_NORMAL = 1u;
const PH_SHADOW = 2u;
const PH_AO = 3u;
const PH_DONE = 4u;

var<workgroup> wg_iters: atomic<u32>;

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}

fn rnd(seed: ptr<function, u32>) -> f32 {
  *seed = pcg(*seed);
  return f32(*seed >> 8u) / 16777216.0;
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

fn ao_height(i: u32) -> f32 {
  return 0.01 + 0.03 * f32(i);
}

fn sky_radiance(rd: vec3f) -> vec3f {
  let y = clamp(rd.y, -1.0, 1.0);
  var c = frame.sky.rgb * select(mix(1.0, 0.25, min(-y * 3.0, 1.0)), mix(1.0, 0.7, y), y >= 0.0);
  let cos_sun = frame.sun_color.w;
  if (dot(rd, frame.sun_dir.xyz) > cos_sun) {
    // the disk's radiance is the sun's irradiance spread over its solid angle
    c += frame.sun_color.rgb / (PI * max(1.0 - cos_sun * cos_sun, 1e-6));
  }
  return c;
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

struct Shaded {
  color: vec3f,
  iters: u32,
}

fn shade(P: vec3f, N: vec3f, rd: vec3f, mat: u32, plocal: vec3f, shadow: f32, occ: f32) -> vec3f {
  let L = frame.sun_dir.xyz;
  let V = -rd;
  let s = eval_material(mat, ShadeInput(P, plocal, N, V));
  let base = clamp(s.base_color, vec3f(0.0), vec3f(1.0));
  let rough = clamp(s.roughness, 0.03, 1.0);
  let metal = clamp(s.metallic, 0.0, 1.0);
  let f0 = mix(vec3f(0.08 * clamp(s.specular, 0.0, 1.0)), base, metal);
  // Schlick goes to 1 at grazing angles even for f0 = 0; below 2% the reflection fades out
  let f90 = clamp(50.0 * max(f0.r, max(f0.g, f0.b)), 0.0, 1.0);
  let diffuse = base * (1.0 - metal);

  let n_l = max(dot(N, L), 0.0);
  let n_v = max(dot(N, V), 1e-4);
  let H = normalize(L + V);
  let n_h = max(dot(N, H), 0.0);
  let a2 = rough * rough * rough * rough;
  let dn = n_h * n_h * (a2 - 1.0) + 1.0;
  let D = a2 / (PI * dn * dn);
  let k = (rough + 1.0) * (rough + 1.0) / 8.0;
  let G = (n_v / (n_v * (1.0 - k) + k)) * (n_l / (n_l * (1.0 - k) + k));
  let F = f0 + (f90 - f0) * pow(1.0 - max(dot(H, V), 0.0), 5.0);
  let spec = D * G * F / (4.0 * n_v * max(n_l, 1e-4));

  let sh = shadow * shadow * (3.0 - 2.0 * shadow);
  // sun strength is the irradiance a surface facing the sun receives, so the BRDF is scaled by pi
  let direct = (diffuse * (1.0 - F) / PI + spec) * PI * n_l * frame.sun_color.rgb * sh;
  let ao = pow(clamp(1.0 - 3.0 * occ, 0.0, 1.0), max(frame.sky.w, 0.0));
  let hemi = mix(0.25, 1.0, 0.5 + 0.5 * N.y);
  let ambient = frame.sky.rgb * hemi * ao * (diffuse + f0 * 0.25);
  return direct + ambient + max(s.emission, vec3f(0.0));
}

fn trace_sample(px: vec2u, round: u32) -> Shaded {
  let size = vec2f(f32(frame.region.y), f32(frame.region.z));
  var seed = pcg(px.x ^ pcg(px.y ^ pcg(round ^ pcg(frame.misc.x))));
  let jitter = vec2f(rnd(&seed), rnd(&seed));
  let uv = (vec2f(px) + jitter) / size * 2.0 - 1.0;
  let ro = frame.eye.xyz;
  let rd = normalize(frame.forward.xyz + uv.x * frame.right.xyz - uv.y * frame.up.xyz);
  let cone = frame.eye.w;
  let L = frame.sun_dir.xyz;
  let sun_on = dot(frame.sun_color.rgb, vec3f(1.0)) > 0.0;

  var phase = PH_MARCH;
  var i = 0u;
  var t = 0.0;
  var hit = false;
  var q = ro;
  var P = ro;
  var N = vec3f(0.0);
  var neps = 1e-4;
  var grad = 1.0;
  var mat = 0u;
  var plocal = vec3f(0.0);
  var shadow = 1.0;
  var st = 0.0;
  var prev = 1e20;
  var sorigin = ro;
  var occ = 0.0;
  var sca = 1.0;
  var iters = 0u;

  for (var n = 0u; n < MAX_ITER; n++) {
    let h = sdf_root(q);
    let d = h.d;
    iters++;

    if (phase == PH_MARCH) {
      var stop = false;
      if (d < max(1e-4, 0.5 * cone * t)) {
        hit = true;
        stop = true;
      } else {
        t += 0.9 * d;
        i++;
        if (t > FAR) {
          stop = true;
        } else if (i >= MAX_MARCH) {
          // Out of steps: a near miss is a grazing hit, not sky. 0.002 t covers a plane at
          // any grazing angle (256 steps of 0.9 d leave at most s e^(-230 s) <= 0.0016 of t).
          hit = d < 0.002 * t;
          stop = true;
        }
      }
      if (hit) {
        mat = h.mat;
        plocal = h.plocal;
      }
      if (stop) {
        if (hit) {
          P = ro + rd * t;
          neps = max(1e-4, cone * t);
          phase = PH_NORMAL;
          i = 0u;
        } else {
          phase = PH_DONE;
        }
      }
    } else if (phase == PH_NORMAL) {
      N += tet(i) * d;
      i++;
      if (i >= 4u) {
        let l = length(N);
        grad = clamp(l / (4.0 * neps), 1e-3, 1.0);
        N = select(-rd, N / max(l, 1e-30), l > 1e-20);
        sorigin = P + N * (2.0 * neps);
        i = 0u;
        if (sun_on && dot(N, L) > 0.0) {
          phase = PH_SHADOW;
        } else {
          shadow = 0.0;
          phase = PH_AO;
        }
      }
    } else if (phase == PH_SHADOW) {
      // iq's improved soft shadow: the clearance d seen from the shadow ray, as an angle
      let y = d * d / (2.0 * prev);
      let dd = sqrt(max(d * d - y * y, 0.0));
      shadow = min(shadow, frame.sun_dir.w * dd / max(st - y, 1e-4));
      prev = d;
      st += clamp(d, max(neps, 0.002), 0.5);
      i++;
      if (shadow < 1e-3 || st > 50.0 || i >= MAX_SHADOW) {
        shadow = clamp(shadow, 0.0, 1.0);
        phase = PH_AO;
        i = 0u;
      }
    } else if (phase == PH_AO) {
      // the slope at the hit undoes a scaled-down d, but only as far as the unscaled near. A tap
      // inside another shape is negative; counting that as extra occlusion gives black patches.
      let clear = max(min(h.near, d / grad), 0.0);
      occ += max(ao_height(i) - clear, 0.0) * sca;
      sca *= 0.95;
      i++;
      if (i >= AO_TAPS) {
        phase = PH_DONE;
      }
    }

    if (phase == PH_DONE) {
      break;
    }
    if (phase == PH_MARCH) {
      q = ro + rd * t;
    } else if (phase == PH_NORMAL) {
      q = P + tet(i) * neps;
    } else if (phase == PH_SHADOW) {
      q = sorigin + L * st;
    } else {
      q = P + N * ao_height(i);
    }
  }

  var c: vec3f;
  let debug = frame.region.w;
  if (debug == 1u) {
    c = heat(f32(iters) / f32(MAX_ITER));
  } else if (debug == 2u) {
    c = select(vec3f(0.0), N * 0.5 + 0.5, hit);
  } else if (!hit) {
    c = sky_radiance(rd);
  } else {
    c = shade(P, N, rd, mat, plocal, shadow, occ);
  }
  return Shaded(c, iters);
}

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
    let c = vec4f(clamp(s.color, vec3f(0.0), vec3f(64.0)), 1.0);
    let idx = frame.region.x + px.y * w + px.x;
    // a tile's first round overwrites whatever an earlier reset left, so nothing is cleared
    if (tile.z == 0u) {
      accum[idx] = select(vec4f(0.0), c, ok);
    } else if (ok) {
      accum[idx] += c;
    }
  }

  workgroupBarrier();
  if (lidx == 0u) {
    atomicAdd(&stats[0], atomicLoad(&wg_iters));
  }
}
`;
