import { describe, expect, it } from "vitest";
import { DispatchSize } from "../src/render/dispatch_size.js";
import {
  REST_LIMIT_MS,
  growthTiles,
  newEstimate,
  pickTiles,
  recordMeasurement,
  restBudget,
  scatterStride,
  tilesForBudget,
  worstCasePixels,
  type DispatchLimits,
} from "../src/render/schedule_model.js";

const REST = { ms: 12.5, limit: REST_LIMIT_MS };
const TILES = 1 << 14;

/** Runs dispatches that take cost(pixels) ms, and returns the sizes of all of them. */
function run(cost: (pixels: number, i: number) => number, o: { count?: number; est?: ReturnType<typeof newEstimate>; tile?: number; iters?: number; maxIters?: number; rest?: boolean } = {}) {
  const est = o.est ?? newEstimate();
  const tile = o.tile ?? 16;
  const limits: DispatchLimits = { tile, maxIters: o.maxIters ?? 2048, worstMs: 500 };
  const sizes: number[] = [];
  for (let i = 0; i < (o.count ?? 400); i++) {
    const n = tilesForBudget(est, REST.ms, TILES, limits, o.rest === false ? undefined : REST.limit);
    const pixels = n * tile * tile;
    sizes.push(pixels);
    recordMeasurement(est, cost(pixels, i), pixels, pixels * (o.iters ?? 200));
  }
  return { est, sizes, last: sizes.slice(-100) };
}

const affine = (a: number, b: number) => (pixels: number) => a + b * pixels;
const median = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];

describe("the size of dispatches at rest", () => {
  it("grows past the budget's size where that's efficient", () => {
    // 225 boxes: 8 ms plus 2.5 µs per pixel. By the average alone it never leaves one tile.
    expect(median(run(affine(8, 0.0025), { rest: false }).last)).toBeLessThan(2000);
    const { last } = run(affine(8, 0.0025));
    expect(median(last)).toBeGreaterThanOrEqual(2048);
    expect(median(last)).toBeLessThanOrEqual(8192);
  });

  it("finds a size for any fixed cost", () => {
    for (const a of [0, 1, 4, 8, 12, 16, 20, 25]) {
      for (const b of [0.0005, 0.002]) {
        const cost = affine(a, b);
        const { sizes, last } = run(cost);
        const size = median(last);
        const label = `a ${a} b ${b}: ${size}`;
        expect(cost(size), label).toBeLessThanOrEqual(REST.limit * 1.15);
        expect(size, label).toBeGreaterThanOrEqual(1024);
        // it doesn't oscillate: at most the odd try of twice the size
        expect(last.filter((x) => Math.abs(x - size) > 0.3 * size).length, label).toBeLessThanOrEqual(10);
        expect(Math.max(...sizes.map(cost)), label).toBeLessThanOrEqual(2 * REST.limit);
      }
    }
  });

  it("stays with the budget where there is no fixed cost", () => {
    for (const b of [0.001, 0.005, 0.036]) {
      const { last } = run(affine(0, b));
      const size = median(last);
      // 36 ms per 1,000 pixels: even the smallest size is too slow, so one tile it is
      expect(size * b, `${b}`).toBeLessThanOrEqual(Math.max(REST.ms * 1.15, 256 * b));
    }
  });

  it("copes with noise", () => {
    let seed = 1;
    const noise = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return 0.7 + (0.6 * (seed >>> 8)) / 0x1000000;
    };
    const { last } = run((px) => (8 + 0.0025 * px) * noise(), { count: 2000 });
    expect(median(last)).toBeGreaterThanOrEqual(2048);
    expect(median(last)).toBeLessThanOrEqual(8192);
  });

  it("shrinks when the cost rises, and grows again", () => {
    const { est } = run(affine(4, 0.0005));
    const high = run(affine(30, 0.01), { est });
    expect(30 + 0.01 * median(high.last)).toBeLessThanOrEqual(45);
    const low = run(affine(4, 0.0005), { est, count: 800 });
    expect(median(low.last)).toBeGreaterThanOrEqual(8192);
  });

  it("starts over where it was after a change", () => {
    const { est, last } = run(affine(8, 0.0025));
    const before = est.size.pixels;
    est.size.changed();
    expect(est.size.pixels).toBe(before);
    expect(median(run(affine(8, 0.0025), { est, count: 20 }).sizes)).toBe(median(last));
  });

  it("leaves large dispatches to the budget", () => {
    const { est, last } = run(affine(0.5, 0.0001));
    const n = tilesForBudget(est, REST.ms, TILES, { tile: 16, maxIters: 2048, worstMs: 500 }, REST.limit);
    expect(n).toBe(tilesForBudget(est, REST.ms, TILES, { tile: 16, maxIters: 2048, worstMs: 500 }));
    expect(median(last)).toBeGreaterThan(100_000);
  });

  it("keeps to the worst case, and to the growth cap", () => {
    for (const a of [0, 2, 8]) {
      for (const b of [0.0005, 0.005, 0.036]) {
        const est = newEstimate();
        const limits = { tile: 16, maxIters: 4096, worstMs: 500 };
        for (let i = 0; i < 300; i++) {
          const cap = growthTiles(est, limits);
          const n = tilesForBudget(est, REST.ms, TILES, limits, REST.limit);
          const pixels = n * 256;
          expect(n).toBeLessThanOrEqual(Math.max(1, cap));
          if (i > 0) {
            // if every pixel ran every evaluation, at the true cost of each
            const worst = pixels * b * (4096 / 200);
            expect(worst, `a ${a} b ${b} ${pixels}`).toBeLessThan(1000);
          }
          recordMeasurement(est, a + b * pixels, pixels, pixels * 200);
        }
      }
    }
  });
});

describe("when a larger size is tried", () => {
  const limits = { tilePixels: 256, budgetPixels: 256, most: Infinity, budgetMs: 12.5, limitMs: 35 };
  const measured = (ms: number) => {
    const size = new DispatchSize();
    for (let i = 0; i < 8; i++) {
      size.record(ms, size.pixels);
    }
    return size;
  };

  it("needs room below the limit", () => {
    expect(measured(20).next(limits)).toBe(2048);
    expect(measured(30).next(limits)).toBe(1024);
  });

  it("needs a worst case that fits", () => {
    expect(measured(5).next({ ...limits, most: 1700 })).toBe(1024);
    expect(measured(5).next({ ...limits, most: 2000 })).toBe(2048);
    const size = measured(5);
    expect(size.next(limits)).toBe(2048);
    expect(size.next({ ...limits, most: 1000 })).toBe(1024);
  });

  it("goes back if that didn't pay", () => {
    for (const [ms, next] of [[27, 2048], [31, 1024]]) {
      const size = measured(20);
      expect(size.next(limits)).toBe(2048);
      for (let i = 0; i < 8; i++) {
        size.record(ms, 2048);
      }
      expect(size.next(limits)).toBe(next);
    }
  });

  it("starts from what the budget allows, rounded up", () => {
    const size = measured(5);
    expect(size.next({ ...limits, budgetPixels: 2560 })).toBe(4096);
    for (let i = 0; i < 8; i++) {
      size.record(17, 4096);
    }
    // 1.6 times the pixels of the budget's 12.5 ms
    expect(size.next({ ...limits, budgetPixels: 2560 })).toBe(2048);
    // and from a whole tile
    expect(new DispatchSize().next({ ...limits, tilePixels: 4096, budgetPixels: 4096 })).toBe(4096);
  });
});

describe("the worst case of a growing dispatch", () => {
  const est = (px: number, msPerIter: number) => ({ ...newEstimate(), lastPixels: px, typicalPixels: px, msPerIter });

  it("doesn't block the next size", () => {
    // 256 pixels of the 225-box scene: 8 ms, 60 evaluations each
    const e = est(256, 8 / (256 * 60));
    expect(500 / (2048 * e.msPerIter)).toBeLessThan(512);
    expect(worstCasePixels(e, 2048, 500)).toBe(512);
  });

  it("underestimates by less than twice, if there's no overhead", () => {
    for (const px of [256, 1024, 4096, 65536]) {
      for (let ms = 1; ms < 2000; ms *= 1.3) {
        const perPixel = ms / px;
        const most = worstCasePixels(est(px, perPixel / 2048), 2048, 500);
        expect(most).toBeGreaterThanOrEqual(500 / perPixel - 1e-6);
        expect(most * perPixel).toBeLessThan(1000);
      }
    }
  });

  it("is the same below the measured size, and no limit without a measurement", () => {
    expect(worstCasePixels(est(4096, 1e-4), 2048, 500)).toBeCloseTo(500 / (2048 * 1e-4), 6);
    expect(worstCasePixels(newEstimate(), 2048, 500)).toBe(Infinity);
  });
});

describe("scattered tiles", () => {
  it("visits each once, for any number of tiles", () => {
    for (let n = 1; n < 300; n++) {
      const rounds = new Uint32Array(n);
      const { tiles } = pickTiles(rounds, 0, n, 1);
      expect(new Set(tiles).size).toBe(n);
    }
  });

  it("spreads a dispatch over the image", () => {
    // 30 x 45 tiles; every 64 in a row reach most of the 45 rows
    const rounds = new Uint32Array(30 * 45);
    expect(scatterStride(rounds.length)).toBeGreaterThan(500);
    const { tiles } = pickTiles(rounds, 100, 64, 1);
    const halves = tiles.filter((t) => t < rounds.length / 2).length;
    expect(halves).toBeGreaterThan(24);
    expect(halves).toBeLessThan(40);
    expect(new Set(tiles.map((t) => Math.floor(t / 30))).size).toBeGreaterThan(30);
  });
});

it("the rest budget is at most 12.5 ms", () => {
  expect(restBudget(16.7)).toBeCloseTo(12.5, 1);
  expect(restBudget(100)).toBe(12.5);
  expect(restBudget(1000 / 144)).toBeCloseTo(5.2, 1);
});
