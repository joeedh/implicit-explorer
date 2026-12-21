/** The blue noise tile is BLUE_SIZE pixels on a side, and repeats across the image. */
export const BLUE_SIZE = 64;
const N = BLUE_SIZE * BLUE_SIZE;
/** The WGSL side is an array<vec4u> holding two 16 bit ranks per word. */
export const BLUE_BYTES = N * 2;

const SIGMA = 1.5;
const RADIUS = 7;

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ulichney's void and cluster: a pattern and the energy that its ones give each pixel. */
class Pattern {
  readonly ones = new Uint8Array(N);
  readonly energy = new Float64Array(N);
  private readonly kernel: Float64Array;

  constructor() {
    const w = 2 * RADIUS + 1;
    this.kernel = new Float64Array(w * w);
    for (let dy = -RADIUS; dy <= RADIUS; dy++) {
      for (let dx = -RADIUS; dx <= RADIUS; dx++) {
        this.kernel[(dy + RADIUS) * w + dx + RADIUS] = Math.exp(-(dx * dx + dy * dy) / (2 * SIGMA * SIGMA));
      }
    }
  }

  /** Sets or clears one pixel and updates the energy, wrapping around the edges. */
  set(i: number, on: boolean) {
    if ((this.ones[i] === 1) === on) {
      return;
    }
    this.ones[i] = on ? 1 : 0;
    const sign = on ? 1 : -1;
    const x = i % BLUE_SIZE;
    const y = (i - x) / BLUE_SIZE;
    const w = 2 * RADIUS + 1;
    for (let dy = -RADIUS; dy <= RADIUS; dy++) {
      const row = ((y + dy + BLUE_SIZE) % BLUE_SIZE) * BLUE_SIZE;
      for (let dx = -RADIUS; dx <= RADIUS; dx++) {
        this.energy[row + ((x + dx + BLUE_SIZE) % BLUE_SIZE)] += sign * this.kernel[(dy + RADIUS) * w + dx + RADIUS];
      }
    }
  }

  /** The pixel with the most energy among those whose state is `on`: the tightest cluster. */
  tightest(on: boolean, rand: () => number): number {
    return this.pick(on, 1, rand);
  }

  /** The pixel with the least energy among those whose state is `on`: the largest void. */
  largestVoid(on: boolean, rand: () => number): number {
    return this.pick(on, -1, rand);
  }

  /** The best pixel by sign * energy, ties chosen at random so that scan order shows no bias. */
  private pick(on: boolean, sign: number, rand: () => number): number {
    let bestE = -Infinity;
    for (let i = 0; i < N; i++) {
      if ((this.ones[i] === 1) === on) {
        bestE = Math.max(bestE, sign * this.energy[i]);
      }
    }
    let seen = 0;
    let best = -1;
    for (let i = 0; i < N; i++) {
      if ((this.ones[i] === 1) === on && sign * this.energy[i] >= bestE - 1e-9) {
        seen++;
        if (rand() * seen < 1) {
          best = i;
        }
      }
    }
    return best;
  }
}

let cached: Uint16Array<ArrayBuffer> | undefined;

/**
 * A tileable blue noise rank for each pixel of a BLUE_SIZE square, row by row: every rank
 * from 0 to BLUE_SIZE^2 - 1 once. Any threshold of the ranks is an evenly spread point set.
 * Made with void and cluster (Ulichney 1993), on a torus so that the tile repeats.
 */
export function blueNoiseRanks(): Uint16Array<ArrayBuffer> {
  if (cached !== undefined) {
    return cached;
  }
  const rand = mulberry32(0x1b1e);
  const p = new Pattern();
  // the initial pattern: random ones, then moved from the tightest cluster to the largest void
  // until that move puts the one back where it was
  const start = Math.floor(N / 10);
  for (let placed = 0; placed < start; ) {
    const i = Math.floor(rand() * N);
    if (p.ones[i] === 0) {
      p.set(i, true);
      placed++;
    }
  }
  for (let guard = 0; guard < N * 4; guard++) {
    const c = p.tightest(true, rand);
    p.set(c, false);
    const v = p.largestVoid(false, rand);
    p.set(v, true);
    if (v === c) {
      break;
    }
  }
  const prototype = p.ones.slice();
  const rank = new Uint16Array(N);
  // phase 1: remove the tightest cluster, so the first ones removed get the highest ranks
  for (let r = start - 1; r >= 0; r--) {
    const c = p.tightest(true, rand);
    p.set(c, false);
    rank[c] = r;
  }
  // phase 2: back from the prototype, fill the largest void until every pixel is a one
  for (let i = 0; i < N; i++) {
    p.set(i, prototype[i] === 1);
  }
  for (let r = start; r < N; r++) {
    const v = p.largestVoid(false, rand);
    p.set(v, true);
    rank[v] = r;
  }
  cached = rank;
  return rank;
}

/** The ranks as the kernel reads them: two 16 bit values per word, the even pixel low. */
export function blueNoiseWords(): Uint32Array<ArrayBuffer> {
  const rank = blueNoiseRanks();
  const words = new Uint32Array(N / 2);
  for (let i = 0; i < N; i += 2) {
    words[i / 2] = rank[i] | (rank[i + 1] << 16);
  }
  return words;
}

/** Largest tile side, in bits, of the hierarchical method's pixel order. */
const TILE_BITS_MAX = 10;

/** log2 of the samples per pixel the hierarchical method plans for: the target, up to a power of 2. */
export function hierarchicalLog2(targetSamples: number): number {
  return Math.min(20, Math.max(0, Math.ceil(Math.log2(Math.max(1, targetSamples)))));
}

/**
 * Bits of each axis of the hierarchical method's pixel tile. Its block offsets are
 * pixel order times 2^log2spp, which has to fit in 32 bits. The kernel has the same formula.
 */
export function hierarchicalTileBits(log2spp: number): number {
  return Math.min(TILE_BITS_MAX, (32 - log2spp) >> 1);
}
