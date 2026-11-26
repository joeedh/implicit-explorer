import { hashHelper, sampleHelper, type HelperHost } from "./common.js";

/**
 * The most a feature point moves from its cell's centre. Above 0.25 the 27-cell search can miss
 * both F1 and F2; tools/noise_bounds.mjs proves 0.24 exact (plan 0009).
 */
export const CELLS_MAX_JITTER = "0.24";

/*
 * Worley noise over the 3×3×3 cells around the point. F1 and F2 are the distances to the
 * nearest and second nearest feature points; id is a random number of the nearest one's cell.
 * The jitter is the Randomness setting times CELLS_MAX_JITTER.
 */
const CELLS = `
struct CellSample {
  f1: f32,
  f2: f32,
  id: f32,
  g1: vec3f,
  g2: vec3f,
}

fn noise_cells(p: vec3f, randomness: f32) -> CellSample {
  let q = clamp(p, vec3f(-1e9), vec3f(1e9));
  let b = floor(q);
  let c = vec3i(b);
  let f = q - b;
  let j = clamp(randomness, 0.0, 1.0) * ${CELLS_MAX_JITTER};
  var out = CellSample(1e9, 1e9, 0.0, vec3f(0.0), vec3f(0.0));
  for (var k = 0; k < 27; k++) {
    let o = vec3i(k % 3, (k / 3) % 3, k / 9) - 1;
    let h = noise_hash(c + o);
    let d = f - (vec3f(o) + 0.5 + j * noise_signed(h));
    let r = length(d);
    let dir = d / max(r, 1e-12);
    if (r < out.f1) {
      out.f2 = out.f1;
      out.g2 = out.g1;
      out.f1 = r;
      out.g1 = dir;
      out.id = f32((h.x ^ h.y) >> 8u) / 16777216.0;
    } else if (r < out.f2) {
      out.f2 = r;
      out.g2 = dir;
    }
  }
  return out;
}`;

export function cellsHelper(ctx: HelperHost): string {
  hashHelper(ctx);
  sampleHelper(ctx);
  ctx.helper("noise_cells", CELLS);
  return "noise_cells";
}

export function cellsModule(): string {
  return CELLS;
}
