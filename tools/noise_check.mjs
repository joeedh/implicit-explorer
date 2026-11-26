#!/usr/bin/env node
/**
 * Checks every noise of plan 0009 on the GPU. Runs while the app is up.
 *
 *   node tools/noise_check.mjs [--port N | --profile DIR] [filter]
 *
 * The filter keeps the subjects whose name contains it. The subjects are:
 *   - the legacy gradient and value fBm, from tests/golden/wgsl/shader_nodes.wgsl
 *   - each lattice kind (gradient, value, simplex, wavelet) in each style (fBm, ridged,
 *     turbulence), with its _grad twin, from src/graph/nodes/noise/lattice.ts
 *   - Cells' F1, F2 and F2 - F1; Gabor and sparse convolution; eroded gradient fBm
 * The noise WGSL is bundled from the sources (tools/kernels_bundle.mjs), and each function is
 * mapped to 0..1 as its node maps it, without the node's clamp, which can hide a NaN.
 *
 * For each subject it checks:
 *   - range: finite, the mean near 0.5 for the centred kinds, at most 1% outside 0..1
 *   - continuity across the first octave's lattice faces (integer planes; half-integer ones
 *     for wavelet; simplex's skewed and inner faces), on both sides of zero: a step across a
 *     face must not be much larger than the steps beside it, nor steeper than the bound
 *   - a finite result for huge and infinite points and for each setting out of range
 *   - lattice kinds: the twin's g against central differences of the value (relative error,
 *     skipping samples within h of a ridged or turbulence kink), and the twin's value
 *   - the bound ratio: the steepest sampled slope (|g|, or secants along random directions for
 *     Cells) against the bound, octaveBound in tools/noise_bounds/octaves.mjs with L₀ from
 *     BASIS_SLOPE (lattice.ts) and waveletSlopeBound() (wavelet_bound.ts), and 1 for F1 and F2,
 *     2 for F2 - F1. It fails above the bound and under a third of it. Gabor, sparse and eroded
 *     are shading only and have no bound.
 * Exits 1 if any check fails.
 */
import { continuity, distribution, outOfRange, secants, stencil } from "./noise_check/cases.mjs";
import { checkContinuity, checkDistribution, checkGradient, checkOutOfRange, checkSecants } from "./noise_check/checks.mjs";
import { openGpu } from "./noise_check/gpu.mjs";
import { K, OUT_FLOATS, SUBJECTS, shader } from "./noise_check/subjects.mjs";

const args = process.argv.slice(2);
const cdpArgs = [];
for (const flag of ["--port", "--profile"]) {
  const i = args.indexOf(flag);
  if (i >= 0) {
    cdpArgs.push(...args.splice(i, 2));
  }
}
const filter = args.join(" ");

const N = 32768;
const TRIPLES = 8192;
const STENCILS = 2048;
const SECANTS = 16384;

/*
 * Central differences step. Each octave's q = p·f + offset rounds to f32, which spoils a step
 * too small for the first octave, while too large a step spoils the finest one's differences:
 * 0.004 / sqrt(f_max) in p keeps both errors near 0.1%.
 */
const stencilStep = (s) => 0.004 / Math.sqrt(Math.min(Math.max(s[2], 1), 8) ** (Math.trunc(Math.min(Math.max(s[0], 1), 8)) - 1));

function plan(subject) {
  const runs = subject.distribution.map((s) => ({ name: `distribution ${JSON.stringify(s)}`, c: distribution(s, N), check: checkDistribution }));
  const cont = subject.distribution[0];
  runs.push({ name: "continuity", c: continuity(cont, subject.planes, subject.offset, TRIPLES), check: checkContinuity });
  runs.push({ name: "out-of-range inputs", c: outOfRange(subject.settings, subject.defaults, subject.heavy), check: checkOutOfRange });
  for (const s of subject.gradSettings ?? []) {
    runs.push({ name: `gradient ${JSON.stringify(s)}`, c: stencil(s, STENCILS, subject.grad.step ?? stencilStep(s), 2), check: checkGradient });
  }
  if (subject.secant) {
    for (const s of subject.distribution) {
      runs.push({ name: `slope ${JSON.stringify(s)}`, c: secants(s, SECANTS, 1e-3), check: checkSecants });
    }
  }
  return runs;
}

const subjects = SUBJECTS.filter((s) => s.name.includes(filter));
if (subjects.length === 0) {
  throw new Error(`no subject matches '${filter}'`);
}
const gpu = await openGpu(cdpArgs, K.waveletTile());
let failed = 0;
let total = 0;
try {
  for (const subject of subjects) {
    const runs = plan(subject);
    const results = await gpu.run(
      shader(subject),
      runs.map((r) => r.c),
      OUT_FLOATS
    );
    runs.forEach((run, i) => {
      const { problems, stats } = run.check(subject, run.c, results[i]);
      total++;
      failed += problems.length > 0 ? 1 : 0;
      const tail = problems.length > 0 ? ` (${problems.join("; ")})` : "";
      console.log(`${problems.length > 0 ? "FAIL" : "ok  "} ${subject.name}: ${run.name}: ${stats}${tail}`);
    });
  }
} finally {
  await gpu.close();
}
console.log(`\n${total - failed} of ${total} checks pass`);
process.exit(failed > 0 ? 1 : 0);
