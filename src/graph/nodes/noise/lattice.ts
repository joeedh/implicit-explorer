import { CLAMP_Q, hashHelper, NoiseStyle, OCTAVE_OFFSET, sampleHelper, type HelperHost } from "./common.js";

/** The lattice noises that sum octaves in a style. */
export type LatticeKind = "gradient" | "value" | "simplex" | "wavelet";

/**
 * One lattice noise: a basis function of a noise-space point, scaled to about -1..1, with a
 * gradient twin. `deps` adds what the WGSL calls.
 */
export interface LatticeBasis {
  wgsl: string;
  gradWgsl: string;
  deps(ctx: HelperHost): void;
}

/*
 * The fBm of gradient and value noise as the first version wrote it, so old files compile to
 * the same WGSL. The corners are visited by a loop: writing the eight out costs three times
 * the compile time per call. The clamps and offsets are the generic loop's too.
 */
const LEGACY_CONTRAST = { gradient: "1.6", value: "1.0" } as const;
const LEGACY_CORNER = {
  gradient: "dot(noise_signed(noise_hash(c + vec3i(o))), f - corner)",
  value: "noise_signed(noise_hash(c + vec3i(o))).x",
} as const;

export const legacyFbm = (kind: "gradient" | "value") => `
fn noise_${kind}(p0: vec3f, detail: f32, roughness: f32, lacunarity: f32) -> f32 {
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
      sum += amp * w.x * w.y * w.z * ${LEGACY_CORNER[kind]};
    }
    total += amp;
    amp *= gain;
    freq *= lac;
  }
  return 0.5 + 0.5 * ${LEGACY_CONTRAST[kind]} * sum / total;
}`;

/** The trilinear corner loop of gradient and value noise, as a value and with its gradient. */
const cornerBasis = (kind: "gradient" | "value", scale: string): LatticeBasis => {
  const data = kind === "gradient" ? "dot(r, f - corner)" : "r.x";
  return {
    wgsl: `
fn nb_${kind}(q: vec3f) -> f32 {
  let b = floor(q);
  let c = vec3i(b);
  let f = q - b;
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  var s = 0.0;
  for (var k = 0u; k < 8u; k++) {
    let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
    let corner = vec3f(o);
    let w = mix(1.0 - u, u, corner);
    let r = noise_signed(noise_hash(c + vec3i(o)));
    s += w.x * w.y * w.z * ${data};
  }
  return ${scale} * s;
}`,
    gradWgsl: `
fn nb_${kind}_g(q: vec3f) -> NoiseSample {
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
    let a = ${data};
    let ww = w.x * w.y * w.z;
    s += ww * a;
    g += a * vec3f(dw.x * w.y * w.z, w.x * dw.y * w.z, w.x * w.y * dw.z);
    ${kind === "gradient" ? "g += ww * r;" : ""}
  }
  return NoiseSample(${scale} * s, ${scale} * g);
}`,
    deps: hashHelper,
  };
};

/*
 * 3D simplex noise with the (0.5 - r²)⁴ kernel: with 0.6, a lattice vertex that isn't one of
 * the four corners can be inside the kernel, which makes a jump (plan 0009). The gradients are
 * the 12 edge directions of a cube.
 */
const SIMPLEX_COMMON = `
fn nb_edge(h: u32) -> vec3f {
  let k = h % 12u;
  let a = select(1.0, -1.0, (k & 1u) != 0u);
  let b = select(1.0, -1.0, (k & 2u) != 0u);
  let axis = k >> 2u;
  return select(select(vec3f(0.0, a, b), vec3f(a, 0.0, b), axis == 1u), vec3f(a, b, 0.0), axis == 0u);
}

fn nb_simplex_frame(q: vec3f, s: ptr<function, vec3f>, i1: ptr<function, vec3f>, i2: ptr<function, vec3f>) -> vec3f {
  *s = floor(q + dot(q, vec3f(1.0 / 3.0)));
  let x0 = q - *s + dot(*s, vec3f(1.0 / 6.0));
  let e = step(x0.yzx, x0.xyz);
  let l = 1.0 - e;
  *i1 = min(e, l.zxy);
  *i2 = max(e, l.zxy);
  return x0;
}`;

/** The simplex noise's scale to about -1..1. Set with tools/noise_bounds.mjs. */
export const SIMPLEX_SCALE = "78.3";

/**
 * Each basis's slope bound in noise space, scale included: the worst case over every hash
 * outcome, from tools/noise_bounds.mjs. The real hash reaches 3.84 of gradient's 7.43.
 */
export const BASIS_SLOPE = { gradient: 7.43, value: 3.762, simplex: 7.12 } as const;

const simplexBasis: LatticeBasis = {
  wgsl: `
fn nb_simplex(q: vec3f) -> f32 {
  var s: vec3f;
  var i1: vec3f;
  var i2: vec3f;
  let x0 = nb_simplex_frame(q, &s, &i1, &i2);
  var n = 0.0;
  for (var k = 0u; k < 4u; k++) {
    let off = select(select(select(vec3f(1.0), i2, k == 2u), i1, k == 1u), vec3f(0.0), k == 0u);
    let x = x0 - off + f32(k) / 6.0;
    let t = max(0.5 - dot(x, x), 0.0);
    let gr = nb_edge(noise_hash(vec3i(s + off)).x);
    n += t * t * t * t * dot(gr, x);
  }
  return ${SIMPLEX_SCALE} * n;
}`,
  gradWgsl: `
fn nb_simplex_g(q: vec3f) -> NoiseSample {
  var s: vec3f;
  var i1: vec3f;
  var i2: vec3f;
  let x0 = nb_simplex_frame(q, &s, &i1, &i2);
  var n = 0.0;
  var g = vec3f(0.0);
  for (var k = 0u; k < 4u; k++) {
    let off = select(select(select(vec3f(1.0), i2, k == 2u), i1, k == 1u), vec3f(0.0), k == 0u);
    let x = x0 - off + f32(k) / 6.0;
    let t = max(0.5 - dot(x, x), 0.0);
    let gr = nb_edge(noise_hash(vec3i(s + off)).x);
    let gx = dot(gr, x);
    let t3 = t * t * t;
    n += t3 * t * gx;
    g += t3 * t * gr - 8.0 * t3 * gx * x;
  }
  return NoiseSample(${SIMPLEX_SCALE} * n, ${SIMPLEX_SCALE} * g);
}`,
  deps: (ctx) => {
    hashHelper(ctx);
    ctx.helper("nb_simplex_common", SIMPLEX_COMMON);
  },
};

const BASES: Partial<Record<LatticeKind, LatticeBasis>> = {
  gradient: cornerBasis("gradient", "1.6"),
  value: cornerBasis("value", "1.0"),
  simplex: simplexBasis,
};

/** Registers a basis defined elsewhere (the wavelet noise, which brings its tile). */
export function registerBasis(kind: LatticeKind, basis: LatticeBasis): void {
  BASES[kind] = basis;
}

function basis(kind: LatticeKind): LatticeBasis {
  const b = BASES[kind];
  if (b === undefined) {
    throw new Error(`no noise basis '${kind}'`);
  }
  return b;
}

const STYLE_NAME: Record<NoiseStyle, string> = {
  [NoiseStyle.FBM]: "fbm",
  [NoiseStyle.RIDGED]: "ridged",
  [NoiseStyle.TURBULENCE]: "turb",
};

/** One octave's term from the basis value n, which is about -1..1. Clamping keeps |n| ≤ 1. */
const STYLE_TERM: Record<NoiseStyle, (n: string) => string> = {
  [NoiseStyle.FBM]: (n) => n,
  [NoiseStyle.RIDGED]: (n) => `(1.0 - min(abs(${n}), 1.0))`,
  [NoiseStyle.TURBULENCE]: (n) => `min(abs(${n}), 1.0)`,
};

/** The gradient of one octave's term, where n is a NoiseSample. */
const STYLE_GRAD: Record<NoiseStyle, (n: string) => string> = {
  [NoiseStyle.FBM]: (n) => `${n}.g`,
  [NoiseStyle.RIDGED]: (n) => `select(-sign(${n}.v) * ${n}.g, vec3f(0.0), abs(${n}.v) >= 1.0)`,
  [NoiseStyle.TURBULENCE]: (n) => `select(sign(${n}.v) * ${n}.g, vec3f(0.0), abs(${n}.v) >= 1.0)`,
};

/** The octave loop's head, shared by the value and gradient functions and by eroded noise. */
export const OCTAVES_HEAD = `
  let octaves = u32(clamp(detail, 1.0, 8.0));
  let gain = clamp(roughness, 0.0, 1.0);
  let lac = clamp(lacunarity, 1.0, 8.0);
  var freq = 1.0;
  var amp = 1.0;
  var total = 0.0;`;

const octaveFn = (kind: LatticeKind, style: NoiseStyle) => {
  const name = `noise_${kind}_${STYLE_NAME[style]}`;
  return {
    name,
    wgsl: `
fn ${name}(p0: vec3f, detail: f32, roughness: f32, lacunarity: f32) -> f32 {${OCTAVES_HEAD}
  var sum = 0.0;
  for (var i = 0u; i < octaves; i++) {
    let q0 = p0 * freq + ${OCTAVE_OFFSET} * f32(i + 1u);
    let n = nb_${kind}(${CLAMP_Q});
    sum += amp * ${STYLE_TERM[style]("n")};
    total += amp;
    amp *= gain;
    freq *= lac;
  }
  return sum / total;
}`,
    gradWgsl: `
fn ${name}_grad(p0: vec3f, detail: f32, roughness: f32, lacunarity: f32) -> NoiseSample {${OCTAVES_HEAD}
  var sum = 0.0;
  var g = vec3f(0.0);
  for (var i = 0u; i < octaves; i++) {
    let q0 = p0 * freq + ${OCTAVE_OFFSET} * f32(i + 1u);
    let n = nb_${kind}_g(${CLAMP_Q});
    sum += amp * ${STYLE_TERM[style]("n.v")};
    g += amp * freq * ${STYLE_GRAD[style]("n")};
    total += amp;
    amp *= gain;
    freq *= lac;
  }
  return NoiseSample(sum / total, g / total);
}`,
  };
};

/**
 * Adds a lattice noise in a style to the module and returns the function to call: (point,
 * detail, roughness, lacunarity) -> f32. fBm is about -1..1, the others about 0..1. Gradient and
 * value fBm are the first version's functions, which return 0..1 already; `mapped` says so.
 */
export function latticeNoise(ctx: HelperHost, kind: LatticeKind, style: NoiseStyle): { fn: string; mapped: boolean } {
  if (style === NoiseStyle.FBM && (kind === "gradient" || kind === "value")) {
    hashHelper(ctx);
    ctx.helper(`noise_${kind}`, legacyFbm(kind));
    return { fn: `noise_${kind}`, mapped: true };
  }
  const b = basis(kind);
  b.deps(ctx);
  ctx.helper(`nb_${kind}`, b.wgsl);
  const o = octaveFn(kind, style);
  ctx.helper(o.name, o.wgsl);
  return { fn: o.name, mapped: false };
}

/** The gradient twin of latticeNoise: (point, detail, roughness, lacunarity) -> NoiseSample. */
export function latticeNoiseGrad(ctx: HelperHost, kind: LatticeKind, style: NoiseStyle): string {
  const b = basis(kind);
  b.deps(ctx);
  sampleHelper(ctx);
  ctx.helper(`nb_${kind}_g`, b.gradWgsl);
  const o = octaveFn(kind, style);
  ctx.helper(`${o.name}_grad`, o.gradWgsl);
  return `${o.name}_grad`;
}

/** A basis with its gradient, for nodes that build on one (eroded noise, warp). */
export function basisGrad(ctx: HelperHost, kind: LatticeKind): string {
  const b = basis(kind);
  b.deps(ctx);
  sampleHelper(ctx);
  ctx.helper(`nb_${kind}_g`, b.gradWgsl);
  return `nb_${kind}_g`;
}

/*
 * Gradient noise with its Hessian, for the exact gradient of eroded noise (plan 0008). Each
 * corner's term is W(f) a(f), with W = w.x w.y w.z and a = r·(f - corner), whose Hessian is 0.
 * So H = Σ a ∇²W + ∇W rᵀ + r ∇Wᵀ, where ∇²W has w'' on the diagonal (u'' = 60 f (2f² - 3f + 1))
 * and products of two w' off it. v and g are computed as nb_gradient_g computes them.
 */
const GRADIENT_HESSIAN = `
struct NoiseSampleH {
  v: f32,
  g: vec3f,
  h: mat3x3f,
}

fn nb_gradient_h(q: vec3f) -> NoiseSampleH {
  let b = floor(q);
  let c = vec3i(b);
  let f = q - b;
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  let ddu = 60.0 * f * (f * (2.0 * f - 3.0) + 1.0);
  var s = 0.0;
  var g = vec3f(0.0);
  var h = mat3x3f();
  for (var k = 0u; k < 8u; k++) {
    let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
    let corner = vec3f(o);
    let w = mix(1.0 - u, u, corner);
    let sgn = corner * 2.0 - 1.0;
    let dw = du * sgn;
    let ddw = ddu * sgn;
    let r = noise_signed(noise_hash(c + vec3i(o)));
    let a = dot(r, f - corner);
    let ww = w.x * w.y * w.z;
    let gw = vec3f(dw.x * w.y * w.z, w.x * dw.y * w.z, w.x * w.y * dw.z);
    s += ww * a;
    g += a * gw;
    g += ww * r;
    let hxy = dw.x * dw.y * w.z;
    let hxz = dw.x * w.y * dw.z;
    let hyz = w.x * dw.y * dw.z;
    let hw = mat3x3f(
      vec3f(ddw.x * w.y * w.z, hxy, hxz),
      vec3f(hxy, w.x * ddw.y * w.z, hyz),
      vec3f(hxz, hyz, w.x * w.y * ddw.z),
    );
    h += hw * a + mat3x3f(gw * r.x, gw * r.y, gw * r.z) + mat3x3f(r * gw.x, r * gw.y, r * gw.z);
  }
  return NoiseSampleH(1.6 * s, 1.6 * g, h * 1.6);
}`;

/** Gradient noise with its gradient and Hessian: nb_gradient_h(q) -> NoiseSampleH. */
export function gradientHessian(ctx: HelperHost): string {
  hashHelper(ctx);
  ctx.helper("nb_gradient_h", GRADIENT_HESSIAN);
  return "nb_gradient_h";
}

/** Every lattice function, for tools/noise_check.mjs. */
export function latticeModule(): string {
  const parts: string[] = [];
  const seen = new Map<string, string>();
  const host: HelperHost = { helper: (name, wgsl) => void (seen.has(name) || seen.set(name, wgsl)) };
  for (const kind of Object.keys(BASES) as LatticeKind[]) {
    for (const style of [NoiseStyle.FBM, NoiseStyle.RIDGED, NoiseStyle.TURBULENCE]) {
      latticeNoise(host, kind, style);
      latticeNoiseGrad(host, kind, style);
    }
  }
  for (const wgsl of seen.values()) {
    parts.push(wgsl);
  }
  return parts.join("\n");
}
