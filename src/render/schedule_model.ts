/**
 * The renderer's cost model and budget arithmetic, kept free of GPU objects so tests can
 * run it. The design is in docs/plans/0003-nodes-and-preview.md (Scheduling).
 */

/** Pixels per tile edge; a tile is TILE x TILE pixels, eight 8x8 workgroups square. */
export const TILE = 64;
export const TILE_PIXELS = TILE * TILE;

/** sdf evaluations one sample can make at most: march, normals, shadow and AO. */
export const MAX_MARCH = 256;
export const MAX_SHADOW = 96;
export const AO_TAPS = 5;
export const MAX_ITERATIONS = MAX_MARCH + 4 + MAX_SHADOW + AO_TAPS;

/** Low-stage scales, in pixels per low-res pixel along each axis. */
export const SCALES = [1, 2, 3, 4, 6, 8] as const;

/** The cap on a whole submit's worst-case cost: well under the ~2 s driver timeout. */
export const WORST_CASE_MS = 500;
export const GROWTH = 1.5;

export interface CostEstimate {
  /** GPU ms for one sample over a million pixels; undefined until measured. */
  msPerMpx?: number;
  /** GPU ms per sdf evaluation, from the kernel's iteration count. */
  msPerIter?: number;
  /** Tiles the last measured dispatch had; growth is capped relative to it. */
  lastTiles: number;
}

export function newEstimate(): CostEstimate {
  return { lastTiles: 1 };
}

const EMA = 0.3;

/** Folds a measured dispatch into the estimate. */
export function recordMeasurement(est: CostEstimate, ms: number, pixels: number, iterations: number, tiles: number) {
  if (!(ms >= 0) || pixels <= 0) {
    return;
  }
  const perMpx = ms / (pixels / 1e6);
  est.msPerMpx = est.msPerMpx === undefined ? perMpx : est.msPerMpx + EMA * (perMpx - est.msPerMpx);
  if (iterations > 0) {
    const perIter = ms / iterations;
    est.msPerIter = est.msPerIter === undefined ? perIter : est.msPerIter + EMA * (perIter - est.msPerIter);
  }
  est.lastTiles = tiles;
}

/**
 * How many tiles fit a budget. Unmeasured, it's one. Otherwise it's the most the average
 * cost allows, capped at GROWTH times the last measured count and by the worst case (every
 * pixel running every iteration) staying under worstMs.
 */
export function tilesForBudget(est: CostEstimate, budgetMs: number, available: number, worstMs = WORST_CASE_MS): number {
  if (available <= 0) {
    return 0;
  }
  if (est.msPerMpx === undefined) {
    return 1;
  }
  const perTile = (est.msPerMpx * TILE_PIXELS) / 1e6;
  let n = Math.floor(budgetMs / Math.max(perTile, 1e-6));
  n = Math.min(n, Math.ceil(est.lastTiles * GROWTH));
  if (est.msPerIter !== undefined) {
    const worstPerTile = TILE_PIXELS * MAX_ITERATIONS * est.msPerIter;
    n = Math.min(n, Math.floor(worstMs / Math.max(worstPerTile, 1e-9)));
  }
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

/** The frame's GPU budget: 12 ms, less on fast displays. */
export function frameBudget(rafIntervalMs: number): number {
  return Math.max(2, Math.min(12, 0.6 * rafIntervalMs));
}

/**
 * Picks up to n distinct tiles that still need samples, round-robin from the cursor, and
 * returns them with the cursor for the next call. A tile is never picked twice in one call:
 * two workgroups on the same tile in one dispatch would race on its pixels.
 */
export function pickTiles(rounds: ArrayLike<number>, cursor: number, n: number, target: number): { tiles: number[]; cursor: number } {
  const tiles: number[] = [];
  const len = rounds.length;
  let next = cursor;
  for (let k = 0; k < len && tiles.length < n; k++) {
    const t = (cursor + k) % len;
    if (rounds[t] < target) {
      tiles.push(t);
      next = (t + 1) % len;
    }
  }
  return { tiles, cursor: next };
}
