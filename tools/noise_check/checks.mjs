/**
 * What tools/noise_check.mjs concludes from each case's results. Each check returns the
 * problems it found and a line of statistics. `r` is a case's results, OUT_FLOATS per item:
 * the mapped value, the value from the gradient twin, and the gradient of the mapped value.
 */
import { DELTA } from "./cases.mjs";
import { OFFSET, OUT_FLOATS } from "./subjects.mjs";

const fmt = (x, d = 4) => (Number.isFinite(x) ? x.toFixed(d) : String(x));
const showItem = (c, i) => {
  const it = Array.from(c.items.subarray(i * 12, i * 12 + 12)).map((x) => (Number.isFinite(x) ? +x.toPrecision(4) : String(x)));
  return `p ${it.slice(0, 3)}, settings ${it.slice(4, 8)}, vector ${it.slice(8, 11)}`;
};

/** f32 rounding of a value near 1, for the tolerances. */
const EPS = 1.2e-7;

/** How far a slope may exceed its bound before it counts: f32 error, not a loose bound. */
const SLOPE_TOL = 1e-3;

/** How far the gradient twin's value may differ from the value function. */
const TWIN_TOL = 1e-4;

/** The largest relative error allowed between g and central differences. */
export const GRAD_TOL = 0.01;

/**
 * Fails the sampled slopes against the bound: above it, or under a third of it. The second test
 * only runs at detail 2 or less: past that the bound sums octaves' worst cases, which random
 * points never line up, so a low ratio there says nothing about the basis bound.
 */
function ratio(problems, maxSlope, bound, slack, args) {
  if (bound === undefined) {
    return "";
  }
  if (maxSlope > bound * (1 + SLOPE_TOL) + slack) {
    problems.push(`a slope of ${fmt(maxSlope)} exceeds the bound ${fmt(bound)}`);
  } else if (maxSlope < bound / 3 && !(args?.[0] > 2)) {
    problems.push(`the steepest slope ${fmt(maxSlope)} is under a third of the bound ${fmt(bound)}`);
  }
  return ` slope ${fmt(maxSlope)} / bound ${fmt(bound)} = ${fmt(maxSlope / bound, 3)}`;
}

function nonFinite(problems, c, r, n) {
  let bad = -1;
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(r[i * OUT_FLOATS])) {
      count++;
      bad = bad < 0 ? i : bad;
    }
  }
  if (count > 0) {
    problems.push(`${count} not finite, e.g. at ${showItem(c, bad)}`);
  }
}

/** The range, the mean, the twin's value, and the bound ratio from |g|. */
export function checkDistribution(subject, c, r) {
  const problems = [];
  nonFinite(problems, c, r, c.count);
  let n = 0;
  let sum = 0;
  let sq = 0;
  let outside = 0;
  let lo = Infinity;
  let hi = -Infinity;
  let twin = 0;
  let slope = 0;
  for (let i = 0; i < c.count; i++) {
    const v = r[i * OUT_FLOATS];
    if (!Number.isFinite(v)) {
      continue;
    }
    n++;
    sum += v;
    sq += v * v;
    outside += v < 0 || v > 1 ? 1 : 0;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
    if (subject.grad) {
      twin = Math.max(twin, Math.abs(r[i * OUT_FLOATS + 1] - v));
      slope = Math.max(slope, Math.hypot(r[i * OUT_FLOATS + 2], r[i * OUT_FLOATS + 3], r[i * OUT_FLOATS + 4]));
    }
  }
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sq / n - mean * mean));
  if (subject.meanHalf && Math.abs(mean - 0.5) > 0.03) {
    problems.push("mean isn't near 0.5");
  }
  if (outside / n > 0.01) {
    problems.push("more than 1% outside 0..1");
  }
  let extra = "";
  if (subject.grad) {
    if (!(twin <= TWIN_TOL)) {
      problems.push(`the gradient twin's value differs by ${twin.toExponential(2)}`);
    }
    extra = ` twin ${twin.toExponential(1)}` + ratio(problems, slope, subject.bound?.(c.args[0]), 1e-5, c.args[0]);
  }
  const stats = `mean ${fmt(mean, 3)} std ${fmt(std, 3)} range ${fmt(lo, 3)}..${fmt(hi, 3)} outside ${fmt((100 * outside) / n, 2)}%`;
  return { problems, stats: stats + extra };
}

/** The bound ratio from secants along random directions, for subjects without a gradient. */
export function checkSecants(subject, c, r) {
  const problems = [];
  nonFinite(problems, c, r, c.count);
  let slope = 0;
  let slack = 0;
  for (let i = 0; i < c.count / 2; i++) {
    const d = Math.abs(r[2 * i * OUT_FLOATS] - r[(2 * i + 1) * OUT_FLOATS]);
    slope = Math.max(slope, d / c.sep[i]);
    slack = Math.max(slack, (4 * EPS) / c.sep[i]);
  }
  return { problems, stats: ratio(problems, slope, subject.bound(c.args[0]), slack, c.args[0]).trim() };
}

/** Jumps across lattice faces, against the steps beside them and against the bound. */
export function checkContinuity(subject, c, r) {
  const problems = [];
  nonFinite(problems, c, r, c.count);
  let cross = 0;
  let side = 0;
  let crossSlope = 0;
  let worst = 0;
  for (let i = 0; i < c.count / 3; i++) {
    const [a, b, d] = [0, 1, 2].map((k) => r[(3 * i + k) * OUT_FLOATS]);
    const j = Math.abs(b - a);
    if (j > cross) {
      cross = j;
      worst = 3 * i;
    }
    side = Math.max(side, Math.abs(d - b));
    crossSlope = Math.max(crossSlope, j / c.sep[2 * i]);
  }
  if (!(cross <= 3 * side + 1e-5)) {
    problems.push(`jumps by ${fmt(cross, 5)} across a face, where the largest step beside one is ${fmt(side, 5)}, at ${showItem(c, worst)}`);
  }
  const bound = subject.bound?.(c.args[0]);
  if (bound !== undefined && crossSlope > bound * 1.05 + 2e-5 / DELTA) {
    problems.push(`a step across a face has slope ${fmt(crossSlope)}, over the bound ${fmt(bound)}`);
  }
  return { problems, stats: `jump ${fmt(cross, 5)} beside ${fmt(side, 5)} (${c.args[1]} faces)` };
}

export function checkOutOfRange(subject, c, r) {
  const problems = [];
  nonFinite(problems, c, r, c.count);
  return { problems, stats: `${c.count} inputs` };
}

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
const ulp = (x) => 2 ** (Math.floor(Math.log2(Math.max(Math.abs(x), 1e-30))) - 23);

/*
 * The most f32 rounding can move a central difference at p, per axis: each octave's
 * q = p·f + offset·(i + 1) rounds by up to half an ulp at both points, which moves the value by
 * up to the octave's share of the bound, slope·(a/A)·ulp(q); plus a few ulps of the value.
 */
function roundingError(subject, settings, p, span) {
  if (subject.grad.single) {
    // one lattice, sampled at p itself
    return (subject.grad.slope * ulp(Math.max(...p.map(Math.abs)))) / span + 1e-6 / span;
  }
  const octaves = Math.trunc(clamp(settings[0], 1, 8));
  const gain = clamp(settings[1], 0, 1);
  const lac = clamp(settings[2], 1, 8);
  let total = 0;
  let err = 0;
  for (let i = 0, amp = 1, freq = 1; i < octaves; i++, amp *= gain, freq *= lac) {
    const q = Math.max(...p.map((x, a) => Math.abs(x * freq + OFFSET[a] * (i + 1))));
    err += amp * ulp(q);
    total += amp;
  }
  return (subject.grad.slope * err) / total / span + 1e-6 / span;
}

/**
 * g against central differences, per sample: |g - fd| / max(|g|, |fd|, B/50), B the bound,
 * after taking off the error f32 rounding can make (roundingError). Ridged and turbulence skip
 * samples whose estimated distance to a kink is under 3h, since a kink within the stencil
 * makes the differences wrong.
 */
export function checkGradient(subject, c, r) {
  const problems = [];
  nonFinite(problems, c, r, c.count);
  // the scale small errors are measured against: the bound, or a stand-in for noises without one
  const B = (subject.grad.scale ?? subject.bound)(c.args[0]);
  const h = c.args[2];
  const errs = [];
  let skipped = 0;
  let worst = 0;
  let worstAt = 0;
  for (let i = 0; i < c.count / 7; i++) {
    const at = (k) => r[(7 * i + k) * OUT_FLOATS];
    const g = [2, 3, 4].map((j) => r[7 * i * OUT_FLOATS + j]);
    if (subject.grad.kinks && r[7 * i * OUT_FLOATS + 5] < 3 * h) {
      skipped++;
      continue;
    }
    const p = Array.from(c.items.subarray(7 * i * 12, 7 * i * 12 + 3));
    const fd = [0, 1, 2].map((a) => (at(1 + 2 * a) - at(2 + 2 * a)) / c.span[3 * i + a]);
    const slack = Math.hypot(...[0, 1, 2].map((a) => roundingError(subject, c.args[0], p, c.span[3 * i + a])));
    const diff = Math.hypot(g[0] - fd[0], g[1] - fd[1], g[2] - fd[2]);
    const e = Math.max(0, diff - slack) / Math.max(Math.hypot(...g), Math.hypot(...fd), B / 50);
    errs.push(e);
    if (!(e <= worst)) {
      worst = e;
      worstAt = 7 * i;
    }
  }
  errs.sort((x, y) => x - y);
  const p99 = errs[Math.floor(errs.length * 0.99)];
  if (!(worst <= GRAD_TOL)) {
    problems.push(`g differs from central differences by ${fmt(worst)} of its size, at ${showItem(c, worstAt)}`);
  }
  if (skipped > 0.75 * (c.count / 7)) {
    problems.push(`${skipped} of ${c.count / 7} samples skipped as kinks`);
  }
  return { problems, stats: `relative error max ${worst.toExponential(2)} p99 ${p99.toExponential(2)}, ${errs.length} used, ${skipped} skipped` };
}
