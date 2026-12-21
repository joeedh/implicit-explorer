import { DebugView } from "../../core/document/render_enums.js";
import { AO_TAPS, MAX_PREVIEW_ITERATIONS, MAX_SHADOW } from "../schedule_model.js";
import { BSDF } from "./bsdf.js";
import { COMMON, ENTRY } from "./common.js";

/*
 * The preview trace kernel. The scene's sdf_root is called from exactly one place, the
 * loop below, which steps through march, normal, shadow and AO phases one evaluation at a
 * time. Backends inline every call site, so this keeps compile time to one copy of the
 * scene: four separate loops compiled 3.7 to 4.6 times slower (plan 0003, Measurements).
 * eval_material, after the loop, is the only other call into generated code.
 */
const PREVIEW = `
const MAX_SHADOW = ${MAX_SHADOW}u;
const AO_TAPS = ${AO_TAPS}u;
const MAX_ITER = ${MAX_PREVIEW_ITERATIONS}u;
const SAMPLE_MAX = 64.0;
// how far past the terminator subsurface scattering lights, as a share of the cosine
const SSS_WRAP = 0.5;

const PH_MARCH = 0u;
const PH_NORMAL = 1u;
const PH_SHADOW = 2u;
const PH_AO = 3u;
const PH_DONE = 4u;

fn rnd(seed: ptr<function, u32>) -> f32 {
  *seed = pcg(*seed);
  return f32(*seed >> 8u) / 16777216.0;
}

fn ao_height(i: u32) -> f32 {
  return 0.01 + 0.03 * f32(i);
}

fn srgb(x: vec3f) -> vec3f {
  return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, x * 12.92, x <= vec3f(0.0031308));
}

// N is the shading normal. The shadow and AO phases already used the geometric one.
fn shade(s: Surface, N: vec3f, V: vec3f, shadow: f32, occ: f32) -> vec3f {
  let m = onb(N);
  let vl = V * m;
  let v = vec3f(vl.xy, max(vl.z, 1e-4));
  let b = bsdf_make(s, v.z, 0.0);
  if (frame.region.w == ${DebugView.ALBEDO}u) {
    return srgb(clamp(b.albedo, vec3f(0.0), vec3f(1.0)));
  }
  let sh = shadow * shadow * (3.0 - 2.0 * shadow);
  var direct = bsdf_eval(b, v, frame.sun_dir.xyz * m).f * PI * frame.sun_color.rgb * sh;
  let scattered = b.sss * clamp(s.base_color, vec3f(0.0), vec3f(1.0));
  if (SUBSURFACE && b.p_sss > 0.0) {
    // The preview has no inside to walk through: the light wraps past the terminator, and
    // the shadow's edge softens by as much.
    let nl = dot(N, frame.sun_dir.xyz);
    let core = clamp(nl, 0.0, 1.0);
    let wrapped = clamp((nl + SSS_WRAP) / (1.0 + SSS_WRAP), 0.0, 1.0);
    direct += scattered * frame.sun_color.rgb * (core * sh + max(wrapped - core, 0.0) * mix(sh, 1.0, 0.6));
  }
  let ao = pow(clamp(1.0 - 3.0 * occ, 0.0, 1.0), max(frame.sky.w, 0.0));
  let hemi = mix(0.25, 1.0, 0.5 + 0.5 * N.y);
  let ambient = frame.sky.rgb * hemi * ao * (b.diffuse + scattered + b.f0 * 0.25);
  return direct + ambient + max(s.emission, vec3f(0.0));
}

// A color for a material id, bright enough to tell apart.
fn id_color(id: u32) -> vec3f {
  let h = pcg(id + 1u);
  return 0.25 + 0.75 * vec3f(f32(h & 255u), f32((h >> 8u) & 255u), f32((h >> 16u) & 255u)) / 255.0;
}

fn trace_sample(px: vec2u, round: u32) -> Sample {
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
  var jsum = mat3x3f();
  var jmean = vec3f(0.0);
  var jsame = true;
  var jmin = 1e30;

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
          // the point just evaluated: an out-of-steps hit has already moved t, but plocal is from q
          P = q;
          neps = max(1e-4, cone * t);
          phase = PH_NORMAL;
          i = 0u;
        } else {
          phase = PH_DONE;
        }
      }
    } else if (phase == PH_NORMAL) {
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

  // the one call into the material, before the debug views, so Normals shows the shading normal
  let V = -rd;
  let Nf = face_viewer(N, V);
  var s = surface_default(Nf);
  var Ns = Nf;
  if (hit) {
    var J = mat3x3f();
    if (LOCAL_JACOBIAN) {
      J = local_jacobian(jsum, jmean, jmin, neps, jsame);
    }
    s = eval_material(mat, ShadeInput(P, plocal, Nf, V, J));
    Ns = face_viewer(shading_normal(s.normal, Nf), V);
  }

  var c = vec3f(0.0);
  switch frame.region.w {
    case ${DebugView.STEPS}u: {
      c = heat(f32(iters) / f32(MAX_ITER));
    }
    case ${DebugView.NORMALS}u: {
      c = select(vec3f(0.0), Ns * 0.5 + 0.5, hit);
    }
    case ${DebugView.MATERIAL}u: {
      c = select(vec3f(0.0), id_color(mat), hit);
    }
    case ${DebugView.DEPTH}u: {
      c = vec3f(select(0.0, 1.0 / (1.0 + 0.2 * t), hit));
    }
    case ${DebugView.SLOPE}u: {
      c = select(vec3f(0.0), heat(grad), hit);
    }
    default: {
      if (hit) {
        c = shade(s, Ns, V, shadow, occ);
      } else if (frame.region.w == 0u) {
        c = sky_gradient(rd);
        if (in_sun(rd)) {
          c += sun_radiance();
        }
      }
    }
  }
  return Sample(c, iters, vec3f(1.0), 0.0, vec3f(0.0));
}
`;

export const PREVIEW_KERNEL = `${COMMON}${BSDF}${PREVIEW}${ENTRY}`;
