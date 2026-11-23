/**
 * The denoiser's passes and cache keys, kept free of GPU objects so tests can run it.
 * Design: docs/plans/0005-path-tracer-and-denoiser.md (Denoiser).
 */

/** Passes of the edge-avoiding filter; their taps are 1, 2, 4, ... pixels apart. */
export const FILTER_PASSES = 5;
/** A canvas with more pixels than this is filtered in strips. */
export const STRIP_PIXELS = 2_000_000;

export type DenoiseStage = "prepare" | "filter" | "finish";

/** One dispatch, over the rows [y0, y1). */
export interface DenoiseStep {
  stage: DenoiseStage;
  /** Pixels between taps. */
  spacing: number;
  /** Which of the two working buffers is read; the other one is written. */
  from: 0 | 1;
  y0: number;
  y1: number;
}

/** Every dispatch of a run over w x h pixels, in order. One goes out per frame. */
export function denoiseSteps(w: number, h: number): DenoiseStep[] {
  const strips = Math.max(1, Math.ceil((w * h) / STRIP_PIXELS));
  const rows = Math.ceil(h / strips / 8) * 8;
  const steps: DenoiseStep[] = [];
  const add = (stage: DenoiseStage, spacing: number, from: 0 | 1) => {
    for (let y0 = 0; y0 < h; y0 += rows) {
      steps.push({ stage, spacing, from, y0, y1: Math.min(h, y0 + rows) });
    }
  };
  add("prepare", 0, 1);
  for (let i = 0; i < FILTER_PASSES; i++) {
    add("filter", 1 << i, (i & 1) as 0 | 1);
  }
  add("finish", 0, (FILTER_PASSES & 1) as 0 | 1);
  return steps;
}

/** What a denoised image was made from. */
export interface DenoiseKey {
  seed: number;
  /** Rounds summed over all tiles, which changes with every sample. */
  rounds: number;
  exposure: number;
}

/** Whether a and b denoise the same samples. Such a result is worth showing, even if its exposure is old. */
export function sameSamples(a: DenoiseKey | undefined, b: DenoiseKey): boolean {
  return a !== undefined && a.seed === b.seed && a.rounds === b.rounds;
}

export function sameKey(a: DenoiseKey | undefined, b: DenoiseKey): boolean {
  return sameSamples(a, b) && a!.exposure === b.exposure;
}
