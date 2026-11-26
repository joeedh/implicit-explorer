/**
 * The functions tools/noise_check.mjs tests, each wrapped as the node maps it to 0..1 (see
 * src/graph/nodes/noise/nodes.ts), with the WGSL that runs them. The noise WGSL comes from the
 * sources through tools/kernels_bundle.mjs, so the check tests what the app compiles.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadKernels } from "../kernels_bundle.mjs";
import { octaveBound } from "../noise_bounds/octaves.mjs";
import { ITEM_FLOATS } from "./cases.mjs";

export const K = await loadKernels();

const repoRoot = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const read = (...p) => fs.readFileSync(path.join(repoRoot, ...p), "utf8");

/** The first octave's offset, which places its lattice planes. */
export const OFFSET = /vec3f\(([^)]+)\)/.exec(K.OCTAVE_OFFSET)[1].split(",").map(Number);

/**
 * Floats each item writes: the mapped value, the value from the gradient twin, the gradient,
 * and for ridged and turbulence, an estimate of the distance in p to the nearest kink.
 */
export const OUT_FLOATS = 6;

// The params and the tile move to group 1, so the items can have group 0.
const paramsDecl = K.PARAMS_DECL.replace("@group(0)", "@group(1)");
const waveletDecl = K.WAVELET_DECL.replace("@group(0)", "@group(1)");
const golden = read("tests", "golden", "wgsl", "shader_nodes.wgsl");
for (const v of OFFSET) {
  if (!golden.includes(String(v))) {
    throw new Error(`The noise offset changed: ${v} isn't in tests/golden/wgsl/shader_nodes.wgsl`);
  }
}

/** Every noise helper the nodes can add, gathered through the same helper hook the codegen uses. */
const helpers = new Map();
const host = { helper: (name, wgsl) => void (helpers.has(name) || helpers.set(name, wgsl)) };

const STYLES = [K.NoiseStyle.FBM, K.NoiseStyle.RIDGED, K.NoiseStyle.TURBULENCE];
const STYLE_NAME = { [K.NoiseStyle.FBM]: "fBm", [K.NoiseStyle.RIDGED]: "ridged", [K.NoiseStyle.TURBULENCE]: "turbulence" };
const KINDS = ["gradient", "value", "simplex", "wavelet"];
const L0 = { ...K.BASIS_SLOPE, wavelet: K.waveletSlopeBound() };
const LATTICE = ["detail", "roughness", "lacunarity"];

const subjects = [];

/*
 * The distance in p to the nearest kink of ridged or turbulence, to first order: each octave's
 * basis n has kinks where n = 0 and |n| = 1, and its slope in p is |∇n|·f. The loop is the
 * octave functions' own.
 */
const kinkFn = (kind) => `
fn check_kink_${kind}(p0: vec3f, detail: f32, roughness: f32, lacunarity: f32) -> f32 {${K.OCTAVES_HEAD}
  var dist = 1e30;
  for (var i = 0u; i < octaves; i++) {
    let q0 = p0 * freq + ${K.OCTAVE_OFFSET} * f32(i + 1u);
    let n = nb_${kind}_g(${K.CLAMP_Q});
    dist = min(dist, min(abs(n.v), abs(1.0 - abs(n.v))) / max(length(n.g) * freq, 1e-20));
    amp *= gain;
    freq *= lac;
  }
  return dist;
}`;

// The golden's legacy fBm, as the app compiled it when the golden was written.
for (const kind of ["gradient", "value"]) {
  subjects.push({
    name: `golden ${kind} fBm`,
    lib: "golden",
    settings: LATTICE,
    defaults: [2, 0.5, 2],
    heavy: [8, 0.5, 2],
    body: `v = noise_${kind}(p, a.x, a.y, a.z);`,
    planes: "integer",
    offset: OFFSET,
    meanHalf: true,
    distribution: [
      [1, 0.5, 2],
      [2, 0.5, 2],
      [8, 0.5, 2],
    ],
  });
}

for (const kind of KINDS) {
  for (const style of STYLES) {
    const noise = K.latticeNoise(host, kind, style);
    const grad = K.latticeNoiseGrad(host, kind, style);
    // TexNoise.emit's mapping; its slope is k times the raw function's
    const fbm = style === K.NoiseStyle.FBM;
    const map = (x) => (noise.mapped || !fbm ? x : `(0.5 + 0.5 * ${x})`);
    const k = fbm ? 0.5 : 1;
    if (!fbm) {
      host.helper(`check_kink_${kind}`, kinkFn(kind));
    }
    subjects.push({
      name: `${kind} ${STYLE_NAME[style]}`,
      lib: "noise",
      settings: LATTICE,
      defaults: [2, 0.5, 2],
      heavy: [8, 0.5, 2],
      body: `v = ${map(`${noise.fn}(p, a.x, a.y, a.z)`)};
  let s = ${grad}(p, a.x, a.y, a.z);
  vg = ${fbm ? "0.5 + 0.5 * s.v" : "s.v"};
  g = ${k} * s.g;${fbm ? "" : `
  kink = check_kink_${kind}(p, a.x, a.y, a.z);`}`,
      planes: kind === "simplex" ? "simplex" : kind === "wavelet" ? "half" : "integer",
      offset: OFFSET,
      meanHalf: fbm,
      grad: { kinks: !fbm, slope: k * L0[kind] },
      distribution: [
        [1, 0.5, 2],
        [2, 0.5, 2],
        [8, 0.5, 2],
      ],
      gradSettings: [
        [1, 0.5, 2],
        [5, 0.6, 2.3],
      ],
      bound: (s) => octaveBound(kind, style, 1, s[0], s[1], s[2], L0[kind]),
    });
  }
}

const cells = K.cellsHelper(host);
for (const [name, expr, bound] of [
  ["F1", "c.f1", 1],
  ["F2", "c.f2", 1],
  ["F2 - F1", "c.f2 - c.f1", 2],
]) {
  subjects.push({
    name: `cells ${name}`,
    lib: "noise",
    settings: ["randomness"],
    defaults: [1],
    heavy: [0.5],
    body: `let c = ${cells}(p, a.x);
  v = ${expr};`,
    planes: "integer",
    offset: [0, 0, 0],
    distribution: [[1], [0.5]],
    bound: () => bound,
    secant: true,
  });
}

const gabor = K.sparseHelper(host, true);
const sparse = K.sparseHelper(host, false);
const erodedFn = K.erodedHelper(host, "gradient");
subjects.push(
  {
    name: "gabor",
    lib: "noise",
    settings: ["impulses", "frequency", "bandwidth", "direction"],
    defaults: [4, 2, 1, [0, 0, 0]],
    heavy: [16, 16, 0.05, [0.3, 0.4, 0.5]],
    body: `v = 0.5 + 0.5 * ${gabor}(p, a.x, a.y, b.xyz, a.z);`,
    planes: "integer",
    offset: [0, 0, 0],
    meanHalf: true,
    distribution: [
      [4, 2, 1, [0, 0, 0]],
      [8, 4, 0.5, [1, 0, 0]],
    ],
  },
  {
    name: "sparse",
    lib: "noise",
    settings: ["impulses"],
    defaults: [4],
    heavy: [16],
    body: `v = 0.5 + 0.5 * ${sparse}(p, a.x);`,
    planes: "integer",
    offset: [0, 0, 0],
    meanHalf: true,
    distribution: [[4], [1], [16]],
  },
  {
    name: "eroded gradient",
    lib: "noise",
    settings: [...LATTICE, "erosion"],
    defaults: [2, 0.5, 2, 1],
    heavy: [8, 0.5, 2, 16],
    body: `v = 0.5 + 0.5 * ${erodedFn}(p, a.x, a.y, a.z, a.w);`,
    planes: "integer",
    offset: OFFSET,
    meanHalf: true,
    distribution: [
      [2, 0.5, 2, 1],
      [8, 0.5, 2, 4],
    ],
  }
);

const noiseLib = [...helpers.values()].join("\n");
// latticeModule() is the lattice part of what the hook gathered; check they agree
for (const part of K.latticeModule().split(/\n(?=fn |struct )/)) {
  if (!noiseLib.includes(part.trim())) {
    throw new Error(`latticeModule() has code the nodes' helpers don't: ${part.trim().slice(0, 80)}`);
  }
}

const LIBS = { golden: `${paramsDecl}\n${waveletDecl}\n${golden}`, noise: `${waveletDecl}\n${noiseLib}` };

/** The compute shader for one subject: each item writes OUT_FLOATS results. */
export function shader(subject) {
  return `${LIBS[subject.lib]}
@group(0) @binding(0) var<storage, read> items: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> results: array<f32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
  // keeps the tile in the auto layout, so group 1 can always hold it
  _ = wavelet_tile[0];
  if (id.x >= arrayLength(&results) / ${OUT_FLOATS}u) { return; }
  let p = items[id.x * ${ITEM_FLOATS / 4}u].xyz;
  let a = items[id.x * ${ITEM_FLOATS / 4}u + 1u];
  let b = items[id.x * ${ITEM_FLOATS / 4}u + 2u];
  var v = 0.0;
  var vg = 0.0;
  var g = vec3f(0.0);
  var kink = 1e30;
  ${subject.body}
  let o = id.x * ${OUT_FLOATS}u;
  results[o] = v;
  results[o + 1u] = vg;
  results[o + 2u] = g.x;
  results[o + 3u] = g.y;
  results[o + 4u] = g.z;
  results[o + 5u] = kink;
}`;
}

export const SUBJECTS = subjects;
