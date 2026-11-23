import type { KernelKind } from "./kernel_kind.js";

/** One accumulation region and its tiles. */
export interface Stage {
  w: number;
  h: number;
  /** First vec4f of the region in accum. */
  base: number;
  /** First epoch slot of its tiles. */
  epochBase: number;
  /** Pixels per tile edge. */
  tile: number;
  /** The kernel it renders with. */
  kind: KernelKind;
  tw: number;
  th: number;
  rounds: Uint32Array;
  cursor: number;
}

export function makeStage(w: number, h: number, base: number, epochBase: number, tile: number, kind: KernelKind): Stage {
  const tw = Math.ceil(w / tile);
  const th = Math.ceil(h / tile);
  return { w, h, base, epochBase, tile, kind, tw, th, rounds: new Uint32Array(tw * th), cursor: 0 };
}
