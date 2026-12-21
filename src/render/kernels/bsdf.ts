import { ENERGY_SIZE, MIN_ROUGHNESS } from "../energy_table.js";

const LAST = ENERGY_SIZE - 1;

/**
 * The reflection model of both kernels: GGX with height-correlated Smith masking, scaled for
 * multiple scattering (Turquin's 1 + f0 (1 / E - 1)), over Lambert scaled by what the
 * specular leaves. Directions are in the normal's frame, z up. Design: docs/plans/0005.
 *
 * With subsurface scattering (plan 0011) the diffuse lobe splits in two: plain Lambert, and a
 * lobe that the path tracer evaluates by a random walk under the surface. bsdf_eval and
 * bsdf_sample only know the first; the path kernel takes the second by its own pick, in
 * [p_spec, p_spec + p_sss) of the lobe number.
 */
export const BSDF = `
struct Bsdf {
  diffuse: vec3f,
  f0: vec3f,
  f90: f32,
  alpha: f32,
  // the multiple scattering factor
  multi: vec3f,
  // chance of sampling the specular
  p_spec: f32,
  // total reflection at the view angle
  albedo: vec3f,
  // the subsurface lobe's weight without the base color, which the walk supplies
  sss: vec3f,
  // chance of taking the subsurface lobe
  p_sss: f32,
}

struct BsdfEval {
  // times the cosine
  f: vec3f,
  pdf: f32,
}

fn energy_at(i: u32, j: u32) -> vec2f {
  let k = j * ${ENERGY_SIZE}u + i;
  let e = energy[k >> 1u];
  return select(e.xy, e.zw, (k & 1u) == 1u);
}

// The share GGX reflects in one scattering: x when F = 1, y when F = (1 - h.v)^5.
fn ggx_energy(nv: f32, rough: f32) -> vec2f {
  let x = pow(clamp(nv, 0.0, 1.0), 1.0 / 3.0) * ${LAST}.0;
  let y = clamp((rough - ${MIN_ROUGHNESS}) / ${1 - MIN_ROUGHNESS}, 0.0, 1.0) * ${LAST}.0;
  let i = min(u32(x), ${LAST - 1}u);
  let j = min(u32(y), ${LAST - 1}u);
  let u = x - f32(i);
  return mix(
    mix(energy_at(i, j), energy_at(i + 1u, j), u),
    mix(energy_at(i, j + 1u), energy_at(i + 1u, j + 1u), u),
    y - f32(j),
  );
}

fn bsdf_make(s: Surface, nv: f32, min_rough: f32) -> Bsdf {
  let base = clamp(s.base_color, vec3f(0.0), vec3f(1.0));
  let rough = max(clamp(s.roughness, ${MIN_ROUGHNESS}, 1.0), min_rough);
  let metal = clamp(s.metallic, 0.0, 1.0);
  let f0 = mix(vec3f(0.08 * clamp(s.specular, 0.0, 1.0)), base, metal);
  // Schlick goes to 1 at grazing angles even for f0 = 0; below 2% the reflection fades out
  let f90 = clamp(50.0 * max(f0.r, max(f0.g, f0.b)), 0.0, 1.0);
  let e = ggx_energy(nv, rough);
  let multi = 1.0 + f0 * (1.0 / e.x - 1.0);
  let spec = clamp((f0 * (e.x - e.y) + f90 * e.y) * multi, vec3f(0.0), vec3f(1.0));
  let reflected = base * (1.0 - metal) * (1.0 - spec);
  let sss_k = select(0.0, clamp(s.subsurface, 0.0, 1.0), SUBSURFACE);
  let diffuse = reflected * (1.0 - sss_k);
  let scattered = reflected * sss_k;
  let ls = max(spec.r, max(spec.g, spec.b));
  let ld = max(diffuse.r, max(diffuse.g, diffuse.b));
  let lw = max(scattered.r, max(scattered.g, scattered.b));
  let total = ls + ld + lw;
  let live = total > 1e-6;
  let p_spec = select(0.0, ls / total, live);
  let p_sss = select(0.0, lw / total, live);
  let sss = (1.0 - metal) * (1.0 - spec) * sss_k;
  return Bsdf(diffuse, f0, f90, rough * rough, multi, p_spec, diffuse + scattered + spec, sss, p_sss);
}

fn bsdf_eval(b: Bsdf, v: vec3f, l: vec3f) -> BsdfEval {
  if (l.z <= 0.0) {
    return BsdfEval(vec3f(0.0), 0.0);
  }
  let h = normalize(v + l);
  let a2 = b.alpha * b.alpha;
  // from x and y, because 1 - z^2 loses its precision when alpha is small
  let dd = (h.x * h.x + h.y * h.y) / a2 + h.z * h.z;
  let D = 1.0 / (PI * a2 * dd * dd);
  let gv = sqrt(v.z * v.z * (1.0 - a2) + a2);
  let gl = sqrt(l.z * l.z * (1.0 - a2) + a2);
  let vis = 0.5 / max(l.z * gv + v.z * gl, 1e-7);
  let F = b.f0 + (b.f90 - b.f0) * pow(1.0 - clamp(dot(h, v), 0.0, 1.0), 5.0);
  let spec = D * vis * F * b.multi * l.z;
  let pdf_spec = D / (2.0 * (v.z + gv));
  return BsdfEval(spec + b.diffuse * (l.z / PI), b.p_spec * pdf_spec + max(1.0 - b.p_spec - b.p_sss, 0.0) * l.z / PI);
}

// A white Lambert surface: where a walk under the surface comes out, its color is already in.
fn bsdf_lambert() -> Bsdf {
  return Bsdf(vec3f(1.0), vec3f(0.0), 0.0, 1.0, vec3f(1.0), 0.0, vec3f(1.0), vec3f(0.0), 0.0);
}

// Visible normals by Dupuy and Benyoub's spherical caps, or the cosine.
fn bsdf_sample(b: Bsdf, v: vec3f, u: vec2f, lobe: f32) -> vec3f {
  let phi = 2.0 * PI * u.x;
  if (lobe < b.p_spec) {
    let w = normalize(vec3f(b.alpha * v.xy, v.z));
    let z = (1.0 - u.y) * (1.0 + w.z) - w.z;
    let c = vec3f(sqrt(clamp(1.0 - z * z, 0.0, 1.0)) * vec2f(cos(phi), sin(phi)), z) + w;
    let h = normalize(vec3f(b.alpha * c.xy, max(c.z, 1e-6)));
    return reflect(-v, h);
  }
  let r = sqrt(u.y);
  return vec3f(r * cos(phi), r * sin(phi), sqrt(max(1.0 - u.y, 0.0)));
}
`;
