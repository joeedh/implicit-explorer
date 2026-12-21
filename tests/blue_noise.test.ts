import { describe, expect, it } from "vitest";
import { BLUE_SIZE, blueNoiseRanks, blueNoiseWords, hierarchicalLog2, hierarchicalTileBits } from "../src/render/blue_noise.js";

const N = BLUE_SIZE * BLUE_SIZE;

describe("blue noise", () => {
  const ranks = blueNoiseRanks();

  it("uses every rank once", () => {
    expect(new Set(ranks).size).toBe(N);
    expect(Math.max(...ranks)).toBe(N - 1);
  });

  it("is deterministic and packs two ranks per word", () => {
    const words = blueNoiseWords();
    expect(words.length).toBe(N / 2);
    expect(words[5] & 0xffff).toBe(ranks[10]);
    expect(words[5] >>> 16).toBe(ranks[11]);
  });

  // the lowest tenth of the ranks, across the wrapped edges, should be spread more evenly than chance
  it("spreads a threshold evenly on a torus", () => {
    const pts: [number, number][] = [];
    for (let i = 0; i < N; i++) {
      if (ranks[i] < N / 10) {
        pts.push([i % BLUE_SIZE, Math.floor(i / BLUE_SIZE)]);
      }
    }
    let nearest = Infinity;
    for (const [i, a] of pts.entries()) {
      for (const b of pts.slice(i + 1)) {
        const dx = Math.min(Math.abs(a[0] - b[0]), BLUE_SIZE - Math.abs(a[0] - b[0]));
        const dy = Math.min(Math.abs(a[1] - b[1]), BLUE_SIZE - Math.abs(a[1] - b[1]));
        nearest = Math.min(nearest, Math.hypot(dx, dy));
      }
    }
    // a tenth of the pixels: the mean spacing is sqrt(10), about 3.2; random points get under 1
    expect(nearest).toBeGreaterThanOrEqual(2);
  });
});

describe("hierarchical method", () => {
  it("plans for the sample target up to a power of 2, and fits its offsets in 32 bits", () => {
    expect(hierarchicalLog2(1)).toBe(0);
    expect(hierarchicalLog2(256)).toBe(8);
    expect(hierarchicalLog2(257)).toBe(9);
    expect(hierarchicalLog2(1e9)).toBe(20);
    for (const log2 of [0, 8, 20]) {
      expect(2 * hierarchicalTileBits(log2) + log2).toBeLessThanOrEqual(32);
    }
  });

});
