/** The smallest size. The others are this times a power of two, so that whole tiles fit. */
const BASE_PIXELS = 1024;
/** Dispatches this large fill any GPU this is likely to run on, so it stays out of it. */
const MAX_PIXELS = 32768;
/** Doubling a dispatch is efficient if it takes at most this many times as long. */
const EFFICIENT = 1.4;
/** Measurements at a size before it's judged. */
const ENOUGH = 4;
/** Dispatches before a size that didn't pay is tried again. */
const RETRY = 240;
/** The same if the worst case didn't allow it, which can change with every measurement. */
const RETRY_CAPPED = 30;
/** A dispatch counts as one of a size from this share of it on; tiles at the edges are smaller. */
const NEAR = 0.85;
/** A larger size is tried only from this share of the limit, as it may take twice as long. */
const TRY_BELOW = 0.75;
const EMA = 0.3;

export interface SizeLimits {
  tilePixels: number;
  /** What the time budget allows, in whole tiles. */
  budgetPixels: number;
  /** What the worst case allows. */
  most: number;
  budgetMs: number;
  /** Time a dispatch may take if it's efficient. */
  limitMs: number;
}

/**
 * How large a kernel's dispatches should be while nothing moves. A dispatch takes a while however
 * small it is, so in a heavy scene the time budget would allow very few pixels, where many more
 * take hardly longer. The size doubles as long as that pays. Design: docs/plans/0007.
 */
export class DispatchSize {
  pixels = BASE_PIXELS;
  /** Average time at this size. */
  private ms: number | undefined;
  /** A smaller size, and what it took. */
  private below: { pixels: number; ms: number } | undefined;
  private count = 0;
  /** Dispatches until the next try of a larger size, or of the smallest. */
  private wait = 0;
  /** Even the smallest size takes too long. */
  private off = false;

  /** Folds in a measured dispatch. Those of other sizes don't count. */
  record(ms: number, pixels: number) {
    if (pixels < NEAR * this.pixels || pixels > this.pixels / NEAR) {
      return;
    }
    this.ms = this.ms === undefined ? ms : this.ms + EMA * (ms - this.ms);
    this.count++;
  }

  /** The view changed, so the times aren't known anymore. */
  changed() {
    this.wait = 0;
    this.off = false;
    this.move(this.pixels, undefined);
  }

  private move(pixels: number, below: { pixels: number; ms: number } | undefined) {
    this.pixels = pixels;
    this.ms = undefined;
    this.below = below;
    this.count = 0;
  }

  /** Pixels the next dispatch should have at least; 0 to leave it to the budget. */
  next(limits: SizeLimits): number {
    const { tilePixels, budgetPixels, most, budgetMs, limitMs } = limits;
    if (budgetPixels > MAX_PIXELS) {
      return 0;
    }
    this.wait = Math.max(0, this.wait - 1);
    if (this.off && this.wait === 0) {
      this.changed();
    }
    const base = Math.max(BASE_PIXELS, tilePixels);
    this.raise(base, budgetPixels, budgetMs);

    const { ms, pixels } = this;
    if (pixels > base && NEAR * pixels > most) {
      this.wait = RETRY_CAPPED;
      this.move(pixels / 2, undefined);
    } else if (ms !== undefined && this.count >= ENOUGH) {
      if (ms > budgetMs && (ms > limitMs || !this.efficient(ms))) {
        this.wait = RETRY;
        this.off = pixels <= base;
        this.move(Math.max(base, pixels / 2), undefined);
      } else if (this.wait === 0 && 2 * pixels <= MAX_PIXELS && 2 * NEAR * pixels <= most && ms <= TRY_BELOW * limitMs) {
        this.move(2 * pixels, { pixels, ms });
      }
    }
    return this.off ? 0 : this.pixels;
  }

  /** Dispatches are at least as large as the budget allows, so nothing smaller is measured. */
  private raise(base: number, budgetPixels: number, budgetMs: number) {
    let size = base;
    while (size < NEAR * budgetPixels) {
      size *= 2;
    }
    if (this.pixels < base) {
      this.move(base, undefined);
    } else if (this.wait === 0 && this.pixels < size) {
      // what the budget allows takes as long as the budget
      this.move(size, budgetPixels < size ? { pixels: budgetPixels, ms: budgetMs } : undefined);
    }
  }

  /** Whether the time grew little enough since the smaller size. */
  private efficient(ms: number): boolean {
    const { below, pixels } = this;
    return below === undefined || ms <= below.ms * EFFICIENT ** Math.log2(pixels / below.pixels);
  }
}
