/**
 * The renderer's cost model and budget arithmetic, kept free of GPU objects so tests can
 * run it. The design is in docs/plans/0003-nodes-and-preview.md (Scheduling).
 */

import { DispatchSize } from "./dispatch_size.js";
import type { KernelKind } from "./kernel_kind.js";

/** Pixels per tile edge a view can use. A dispatch covers at least one tile. */
export const TILE_SIZES = [64, 32, 16] as const;
export const MIN_TILE = 16;

/** sdf evaluations one preview sample can make at most: march, normals, shadow and AO. */
export const MAX_MARCH = 256;
export const MAX_SHADOW = 96;
export const AO_TAPS = 5;
export const MAX_PREVIEW_ITERATIONS = MAX_MARCH + 4 + MAX_SHADOW + AO_TAPS;

/**
 * What scenes with subsurface scattering add to a path's evaluations: room for a few walks
 * under the surface, which the path kernel gives up after 400 evaluations each.
 */
export const SSS_ITERATIONS = 1536;

/** sdf evaluations one sample of a kernel can make at most. A path that gets there ends. */
export function maxIterations(kind: KernelKind, maxBounces: number, subsurface = false): number {
  if (kind !== "path") {
    return MAX_PREVIEW_ITERATIONS;
  }
  return Math.max(1024, Math.min(4096, 256 * maxBounces)) + (subsurface ? SSS_ITERATIONS : 0);
}

/** Low-stage scales, in pixels per low-res pixel along each axis. */
export const SCALES = [1, 2, 3, 4, 6, 8] as const;

/** The cap on a whole submit's worst-case cost: well under the ~2 s driver timeout. */
export const WORST_CASE_MS = 500;
/** How much a dispatch may grow over the last measured one: fast while it's tiny. */
export const GROWTH = 1.5;
export const EARLY_GROWTH = 4;
const EARLY_PIXELS = 4096;
/** A dispatch that can't take longer than this may grow faster: far below any driver timeout. */
const SAFE_MS = 50;
/** A reading the timestamps' 0.1 ms steps rounded down to nothing counts as this. */
const ZERO_MS = 0.05;
/** What a kernel's next dispatch may grow from when the view has changed since it last ran. */
const STALE_PIXELS = 32768;
/** When a dispatch grows, its worst case may grow as if it had this many pixels more. */
const OVERHEAD_PIXELS = 2048;
/** But only up to this many times the measured size. */
const OVERHEAD_GROWTH = 2;
/** Time a submit may take at rest, if its size is efficient. */
export const REST_LIMIT_MS = 35;
/** Measurements of a new pipeline before its tile size is trusted. */
export const SETTLED_MEASUREMENTS = 5;

export interface CostEstimate {
  /** GPU ms for one sample over a million pixels; undefined until measured. */
  msPerMpx?: number;
  /** GPU ms per sdf evaluation, from the kernel's iteration count. */
  msPerIter?: number;
  /** Pixels in the last measured dispatch; growth is capped relative to it. */
  lastPixels: number;
  /** Pixels in a typical recent dispatch, which measurements are weighted against. */
  typicalPixels: number;
  measurements: number;
  /** The size of dispatches at rest. */
  size: DispatchSize;
}

export function newEstimate(): CostEstimate {
  return { lastPixels: 0, typicalPixels: 0, measurements: 0, size: new DispatchSize() };
}

const EMA = 0.3;

/**
 * Folds a measured dispatch into the estimate. The timestamps can be as coarse as 0.1 ms, so
 * a dispatch counts less when it's smaller than usual, and one much larger replaces the rest.
 */
export function recordMeasurement(est: CostEstimate, ms: number, pixels: number, iterations: number) {
  if (!(ms >= 0) || pixels <= 0) {
    return;
  }
  ms = ms > 0 ? ms : ZERO_MS;
  const alpha = pixels >= 3 * est.typicalPixels ? 1 : EMA * Math.min(1, pixels / est.typicalPixels);
  const fold = (old: number | undefined, x: number) => (old === undefined ? x : old + alpha * (x - old));
  est.msPerMpx = fold(est.msPerMpx, ms / (pixels / 1e6));
  if (iterations > 0) {
    est.msPerIter = fold(est.msPerIter, ms / iterations);
  }
  est.typicalPixels = fold(est.typicalPixels, pixels);
  est.lastPixels = pixels;
  est.measurements++;
  est.size.record(ms, pixels);
}

/** What bounds one dispatch, apart from the time budget. */
export interface DispatchLimits {
  /** Pixels per tile edge. */
  tile: number;
  /** See maxIterations. */
  maxIters: number;
  /** The worst case a submit may have, shared among the views in it. */
  worstMs: number;
}

/** The cost of one tile if every pixel runs every iteration; undefined when unmeasured. */
export function worstTileMs(est: CostEstimate, tile: number, maxIters: number): number | undefined {
  return est.msPerIter === undefined ? undefined : tile * tile * maxIters * est.msPerIter;
}

/** The largest tile whose worst case fits; the smallest while unmeasured. */
export function pickTileSize(est: CostEstimate, maxIters: number, worstMs: number): number {
  return TILE_SIZES.find((t) => (worstTileMs(est, t, maxIters) ?? Infinity) <= worstMs) ?? MIN_TILE;
}

/**
 * The most pixels a dispatch may have for its worst case to fit. The cost per evaluation is too
 * high if it was measured on a small dispatch, so growth gets some credit, up to a point.
 */
export function worstCasePixels(est: CostEstimate, maxIters: number, worstMs: number): number {
  const perPixel = maxIters * (est.msPerIter ?? 0);
  if (perPixel <= 0) {
    return Infinity;
  }
  const from = Math.max(est.lastPixels, est.typicalPixels);
  const linear = worstMs / perPixel;
  if (linear <= from) {
    return linear;
  }
  const credited = (linear / Math.max(from, 1)) * (from + OVERHEAD_PIXELS) - OVERHEAD_PIXELS;
  return Math.max(linear, Math.min(credited, OVERHEAD_GROWTH * from));
}

/** Forgets how large a kernel's dispatches were, when its cost may be for another view. */
export function distrustSize(est: CostEstimate) {
  est.lastPixels = Math.min(est.lastPixels, STALE_PIXELS);
  est.typicalPixels = Math.min(est.typicalPixels, STALE_PIXELS);
}

/**
 * How many tiles a dispatch may have after the last measured ones. The last alone won't do,
 * since an image's final dispatch is a small leftover.
 */
export function growthTiles(est: CostEstimate, limits: DispatchLimits): number {
  const pixels = limits.tile * limits.tile;
  const from = Math.max(est.lastPixels, est.typicalPixels);
  const n = Math.ceil((from * (from < EARLY_PIXELS ? EARLY_GROWTH : GROWTH)) / pixels);
  const worst = worstTileMs(est, limits.tile, limits.maxIters);
  return worst !== undefined && worst > 0 && from >= EARLY_PIXELS ? Math.max(n, Math.floor(SAFE_MS / worst)) : n;
}

/**
 * How many tiles fit a budget. Unmeasured, it's one. Otherwise it's the most the average
 * cost allows, capped by growthTiles and by the worst case. At rest, it may be more if the
 * dispatch then takes at most restMs and that's efficient.
 */
export function tilesForBudget(est: CostEstimate, budgetMs: number, available: number, limits: DispatchLimits, restMs?: number): number {
  if (available <= 0) {
    return 0;
  }
  if (est.msPerMpx === undefined) {
    return 1;
  }
  const pixels = limits.tile * limits.tile;
  let n = Math.floor(budgetMs / Math.max((est.msPerMpx * pixels) / 1e6, 1e-6));
  const most = worstCasePixels(est, limits.maxIters, limits.worstMs);
  if (restMs !== undefined) {
    const size = { tilePixels: pixels, budgetPixels: Math.min(n, available) * pixels, most, budgetMs, limitMs: restMs };
    n = Math.max(n, Math.floor(est.size.next(size) / pixels));
  }
  n = Math.min(n, growthTiles(est, limits), Math.floor(most / pixels));
  return Math.max(1, Math.min(n, available));
}

/** Predicted ms for one sample over w x h pixels; undefined when unmeasured. */
export function predictMs(est: CostEstimate, w: number, h: number): number | undefined {
  return est.msPerMpx === undefined ? undefined : (est.msPerMpx * w * h) / 1e6;
}

/**
 * The low-stage scale: the smallest whose whole region fits the budget. An unmeasured
 * estimate takes the cheapest. With `current`, the scale only changes when its prediction
 * leaves [0.33, 1.5] of the budget, so it doesn't flicker during an orbit.
 */
export function pickScale(est: CostEstimate, w: number, h: number, budgetMs: number, current?: number): number {
  const cost = (s: number) => predictMs(est, Math.ceil(w / s), Math.ceil(h / s));
  if (est.msPerMpx === undefined) {
    return SCALES[SCALES.length - 1];
  }
  if (current !== undefined) {
    const c = cost(current)!;
    if (c <= budgetMs * 1.5 && c >= budgetMs * 0.33) {
      return current;
    }
    if (c < budgetMs * 0.33 && current === SCALES[0]) {
      return current;
    }
  }
  for (const s of SCALES) {
    if (cost(s)! <= budgetMs) {
      return s;
    }
  }
  return SCALES[SCALES.length - 1];
}

/** Tiles of a region at a scale. */
function tilesAt(w: number, h: number, scale: number, tile: number): number {
  return Math.ceil(Math.ceil(w / scale) / tile) * Math.ceil(Math.ceil(h / scale) / tile);
}

/** The smallest scale from `scale` on whose whole region one dispatch may already cover, if any. */
export function coveredScale(est: CostEstimate, w: number, h: number, scale: number, limits: DispatchLimits): number | undefined {
  const n = growthTiles(est, limits);
  return SCALES.find((s) => s >= scale && tilesAt(w, h, s, limits.tile) <= n);
}

/** The frame's GPU budget: 12 ms, less on fast displays. */
export function frameBudget(rafIntervalMs: number): number {
  return Math.max(2, Math.min(12, 0.6 * rafIntervalMs));
}

/** The budget at rest. From about 15 ms on, the UI's latency rises. */
export function restBudget(rafIntervalMs: number): number {
  return Math.max(2, Math.min(12.5, 0.75 * rafIntervalMs));
}

/** A step that visits each of n things once, and neighbors far apart. */
export function scatterStride(n: number): number {
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  let stride = Math.max(1, Math.round(0.618 * n));
  while (gcd(stride, n) !== 1) {
    stride++;
  }
  return stride;
}

/**
 * Picks up to n distinct tiles that still need samples, round-robin from the cursor, and
 * returns them with the cursor for the next call. They're scattered, so that a dispatch is a
 * mixture of cheap and costly ones; the cursor counts in scattered order. A tile is never picked twice in one call:
 * two workgroups on the same tile in one dispatch would race on its pixels.
 */
export function pickTiles(rounds: ArrayLike<number>, cursor: number, n: number, target: number): { tiles: number[]; cursor: number } {
  const tiles: number[] = [];
  const len = rounds.length;
  const stride = scatterStride(len);
  let next = cursor;
  for (let k = 0; k < len && tiles.length < n; k++) {
    const i = (cursor + k) % len;
    const t = (i * stride) % len;
    if (rounds[t] < target) {
      tiles.push(t);
      next = (i + 1) % len;
    }
  }
  return { tiles, cursor: next };
}
