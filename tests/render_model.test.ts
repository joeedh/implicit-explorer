import { describe, expect, it } from "vitest";
import { OrbitCamera } from "../src/render/camera.js";
import {
  MAX_ITERATIONS,
  TILE_PIXELS,
  frameBudget,
  newEstimate,
  pickScale,
  pickTiles,
  recordMeasurement,
  tilesForBudget,
} from "../src/render/schedule_model.js";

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
    expect(tilesForBudget(est, 12, 1000)).toBe(1);
    recordMeasurement(est, 0.01, TILE_PIXELS, 1000, 1);
    expect(tilesForBudget(est, 12, 1000)).toBe(2);
    recordMeasurement(est, 0.02, TILE_PIXELS * 2, 2000, 2);
    expect(tilesForBudget(est, 12, 1000)).toBe(3);
  });

  it("fits the budget once grown, and never exceeds the tiles available", () => {
    const est = { msPerMpx: 10, lastTiles: 1000 };
    // 10 ms/Mpx is 0.041 ms per tile, so 12 ms is 292 tiles
    expect(tilesForBudget(est, 12, 1000)).toBe(292);
    expect(tilesForBudget(est, 12, 7)).toBe(7);
    expect(tilesForBudget(est, 12, 0)).toBe(0);
  });

  it("caps the worst case of a submit", () => {
    // cheap on average, but each iteration costs enough that a full march would be slow
    const est = { msPerMpx: 1, msPerIter: 1e-6, lastTiles: 10000 };
    const n = tilesForBudget(est, 12, 10000, 500);
    expect(n * TILE_PIXELS * MAX_ITERATIONS * 1e-6).toBeLessThanOrEqual(500);
    expect(n).toBeLessThan(tilesForBudget({ msPerMpx: 1, lastTiles: 10000 }, 12, 10000));
  });

  it("picks the cheapest scale when unmeasured, and keeps its scale within the hysteresis band", () => {
    expect(pickScale(newEstimate(), 1920, 1080, 12)).toBe(8);
    const est = { msPerMpx: 40, lastTiles: 1 }; // 1080p is 83 ms
    const s = pickScale(est, 1920, 1080, 12);
    expect(s).toBe(3); // 1/9 of the pixels: 9.2 ms
    // a small cost change keeps the scale
    expect(pickScale({ msPerMpx: 50, lastTiles: 1 }, 1920, 1080, 12, s)).toBe(3);
    // a large one moves it
    expect(pickScale({ msPerMpx: 200, lastTiles: 1 }, 1920, 1080, 12, s)).toBe(6); // 320x180 is 11.5 ms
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
