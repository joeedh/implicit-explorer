import { describe, expect, it } from "vitest";
import { OrbitCamera } from "../src/render/camera.js";
import {
  MAX_PREVIEW_ITERATIONS,
  MIN_TILE,
  coveredScale,
  distrustSize,
  frameBudget,
  growthTiles,
  maxIterations,
  SSS_ITERATIONS,
  newEstimate,
  pickScale,
  pickTileSize,
  pickTiles,
  recordMeasurement,
  tilesForBudget,
  worstTileMs,
} from "../src/render/schedule_model.js";

const limits = { tile: 64, maxIters: MAX_PREVIEW_ITERATIONS, worstMs: 500 };
const TILE_PIXELS = 64 * 64;
const estimate = (o: { msPerMpx?: number; msPerIter?: number; lastPixels?: number; typicalPixels?: number }) => ({ ...newEstimate(), ...o });

const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe("orbit camera", () => {
  it("has an orthonormal basis looking at the target", () => {
    const c = new OrbitCamera();
    c.target[1] = 1;
    c.orbit(123, -50);
    const { eye, right, up, forward } = c.basis();
    for (const v of [right, up, forward]) {
      expect(dot(v, v)).toBeCloseTo(1, 6);
    }
    expect(dot(right, up)).toBeCloseTo(0, 6);
    expect(dot(right, forward)).toBeCloseTo(0, 6);
    expect(dot(up, forward)).toBeCloseTo(0, 6);
    const toTarget = [c.target[0] - eye[0], c.target[1] - eye[1], c.target[2] - eye[2]];
    expect(dot(toTarget, forward)).toBeCloseTo(c.distance, 5);
  });

  it("undoes an orbit with the opposite orbit, and clamps the pitch", () => {
    const c = new OrbitCamera();
    const before = c.basis().eye;
    c.orbit(40, 30);
    c.orbit(-40, -30);
    c.basis().eye.forEach((x, i) => expect(x).toBeCloseTo(before[i], 6));
    c.orbit(0, 500);
    expect(c.pitch).toBe(89);
  });

  it("pans the target in the view plane", () => {
    const c = new OrbitCamera();
    const { forward } = c.basis();
    c.pan(30, -20, 600);
    expect(dot([c.target[0], c.target[1], c.target[2]], forward)).toBeCloseTo(0, 6);
    expect(Math.hypot(c.target[0], c.target[1], c.target[2])).toBeGreaterThan(0);
  });
});

describe("schedule model", () => {
  it("starts with one tile and grows by at most 1.5x per measurement", () => {
    const est = newEstimate();
    expect(tilesForBudget(est, 12, 1000, limits)).toBe(1);
    recordMeasurement(est, 0.01, TILE_PIXELS, 100);
    expect(tilesForBudget(est, 12, 1000, limits)).toBe(2);
    recordMeasurement(est, 0.02, TILE_PIXELS * 2, 200);
    expect(tilesForBudget(est, 12, 1000, limits)).toBe(3);
  });

  it("grows at once to what can't take long, but not from a tiny sample", () => {
    const cheap = estimate({ msPerMpx: 5, msPerIter: 5e-8, lastPixels: 8192 });
    // 4096 pixels of 361 iterations take 0.074 ms at worst, so 50 ms are 676 tiles
    expect(growthTiles(cheap, limits)).toBe(676);
    expect(growthTiles({ ...cheap, lastPixels: 256 }, limits)).toBe(1);
    expect(growthTiles({ ...cheap, msPerIter: 5e-4 }, limits)).toBe(3);
    expect(growthTiles({ ...cheap, msPerIter: 5e-4, lastPixels: 441, typicalPixels: 409600 }, limits)).toBe(150);
  });

  it("doesn't take a reading of zero for free", () => {
    const est = newEstimate();
    recordMeasurement(est, 0, 256, 1000);
    expect(est.msPerMpx).toBeGreaterThan(0);
    expect(est.msPerIter).toBeGreaterThan(0);
  });

  it("finds a scale that one dispatch may cover", () => {
    const est = estimate({ msPerMpx: 5, msPerIter: 5e-4, lastPixels: 20 * TILE_PIXELS });
    // 30 tiles: 960x720 has 180, then 48, then 20
    expect(coveredScale(est, 960, 720, 1, limits)).toBe(3);
    expect(coveredScale(est, 960, 720, 4, limits)).toBe(4);
    expect(coveredScale({ ...est, lastPixels: 2 }, 960, 720, 1, limits)).toBeUndefined();
    distrustSize(est);
    expect(est.lastPixels).toBe(32768);
  });

  it("grows faster while the dispatches are tiny, whatever the tile size", () => {
    const est = newEstimate();
    const small = { ...limits, tile: MIN_TILE };
    expect(tilesForBudget(est, 12, 1000, small)).toBe(1);
    recordMeasurement(est, 0.01, MIN_TILE * MIN_TILE, 10);
    expect(tilesForBudget(est, 12, 1000, small)).toBe(4);
    recordMeasurement(est, 0.01, TILE_PIXELS, 100);
    expect(tilesForBudget(est, 12, 1000, small)).toBe(24);
    expect(tilesForBudget(est, 12, 1000, limits)).toBe(2);
  });

  it("weights measurements by their size", () => {
    const est = newEstimate();
    // a tiny dispatch rounded up to 0.1 ms says 390 ms per megapixel
    recordMeasurement(est, 0.1, 256, 2560);
    expect(est.msPerMpx).toBeCloseTo(390.625, 3);
    // a much larger one replaces it
    recordMeasurement(est, 1, 100_000, 1e6);
    expect(est.msPerMpx).toBeCloseTo(10, 6);
    expect(est.msPerIter).toBeCloseTo(1e-6, 12);
    // a leftover tile hardly moves it, and a usual one moves it by 30%
    recordMeasurement(est, 0.1, 256, 2560);
    expect(est.msPerMpx).toBeLessThan(10.4);
    const before = est.msPerMpx!;
    recordMeasurement(est, 2, 100_000, 1e6);
    expect(est.msPerMpx! - before).toBeGreaterThan(0.29 * (20 - before));
  });

  it("bounds a tile's worst case by its size", () => {
    expect(maxIterations("preview", 64)).toBe(MAX_PREVIEW_ITERATIONS);
    expect(maxIterations("preview", 4, true)).toBe(MAX_PREVIEW_ITERATIONS);
    expect(maxIterations("path", 1, true)).toBe(1024 + SSS_ITERATIONS);
    expect(maxIterations("path", 64, true)).toBe(4096 + SSS_ITERATIONS);
    expect([1, 4, 8, 16, 64].map((b) => maxIterations("path", b))).toEqual([1024, 1024, 2048, 4096, 4096]);
    expect(pickTileSize(newEstimate(), 1024, 500)).toBe(MIN_TILE);
    for (const msPerIter of [1e-9, 1e-5, 1.2e-4, 3e-4, 1e-3]) {
      const est = estimate({ msPerIter });
      const tile = pickTileSize(est, 1024, 500);
      if (tile !== MIN_TILE) {
        expect(worstTileMs(est, tile, 1024)).toBeLessThanOrEqual(500);
      }
      if (tile !== 64) {
        expect(worstTileMs(est, tile * 2, 1024)).toBeGreaterThan(500);
      }
    }
    expect(pickTileSize(estimate({ msPerIter: 1e-5 }), 1024, 500)).toBe(64);
    expect(pickTileSize(estimate({ msPerIter: 3e-4 }), 1024, 500)).toBe(32);
    // two views share the cap
    expect(pickTileSize(estimate({ msPerIter: 3e-4 }), 1024, 250)).toBe(16);
  });

  it("fits the budget once grown, and never exceeds the tiles available", () => {
    const est = estimate({ msPerMpx: 10, lastPixels: 1000 * TILE_PIXELS });
    // 10 ms/Mpx is 0.041 ms per tile, so 12 ms is 292 tiles
    expect(tilesForBudget(est, 12, 1000, limits)).toBe(292);
    expect(tilesForBudget(est, 12, 7, limits)).toBe(7);
    expect(tilesForBudget(est, 12, 0, limits)).toBe(0);
  });

  it("caps the worst case of a submit", () => {
    // cheap on average, but each iteration costs enough that a full march would be slow
    const est = estimate({ msPerMpx: 1, msPerIter: 1e-6, lastPixels: 10000 * TILE_PIXELS });
    const n = tilesForBudget(est, 12, 10000, limits);
    expect(n * TILE_PIXELS * MAX_PREVIEW_ITERATIONS * 1e-6).toBeLessThanOrEqual(500);
    expect(n).toBeLessThan(tilesForBudget(estimate({ msPerMpx: 1, lastPixels: 10000 * TILE_PIXELS }), 12, 10000, limits));
  });

  it("picks the cheapest scale when unmeasured, and keeps its scale within the hysteresis band", () => {
    expect(pickScale(newEstimate(), 1920, 1080, 12)).toBe(8);
    const est = estimate({ msPerMpx: 40 }); // 1080p is 83 ms
    const s = pickScale(est, 1920, 1080, 12);
    expect(s).toBe(3); // 1/9 of the pixels: 9.2 ms
    // a small cost change keeps the scale
    expect(pickScale(estimate({ msPerMpx: 50 }), 1920, 1080, 12, s)).toBe(3);
    // a large one moves it
    expect(pickScale(estimate({ msPerMpx: 200 }), 1920, 1080, 12, s)).toBe(6); // 320x180 is 11.5 ms
  });

  it("ties the budget to the display rate", () => {
    expect(frameBudget(16.7)).toBe(10.02);
    expect(frameBudget(1000 / 144)).toBeCloseTo(4.17, 2);
    expect(frameBudget(100)).toBe(12);
  });

  it("never picks a tile twice in one dispatch, and visits every tile evenly", () => {
    // 360 tiles, 100 per dispatch: the old picker wrapped and repeated tiles here
    const rounds = new Uint32Array(360);
    let cursor = 0;
    for (let d = 0; d < 40; d++) {
      const pick = pickTiles(rounds, cursor, 100, 32);
      expect(new Set(pick.tiles).size).toBe(pick.tiles.length);
      for (const t of pick.tiles) {
        rounds[t]++;
      }
      cursor = pick.cursor;
      expect(Math.max(...rounds) - Math.min(...rounds)).toBeLessThanOrEqual(1);
    }
    // finished tiles are skipped; nothing is picked once all are done
    rounds.fill(32);
    rounds[7] = 31;
    expect(pickTiles(rounds, 100, 50, 32).tiles).toEqual([7]);
    rounds[7] = 32;
    expect(pickTiles(rounds, 0, 50, 32).tiles).toEqual([]);
  });
});
