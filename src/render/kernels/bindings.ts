import { PARAMS_DECL, WAVELET_DECL } from "../../graph/codegen/prelude.js";
import { BLUE_BYTES } from "../blue_noise.js";
import { ENERGY_SIZE } from "../energy_table.js";

/**
 * Bindings shared by every trace pipeline. Group 0 is the compile's params buffer and the
 * wavelet tile; group 1 belongs to a view. The layout objects in resources.ts must match these declarations.
 */
export const FRAME_DECL = `struct Frame {
  // xyz: camera position; w: angle one pixel covers, in radians
  eye: vec4f,
  // right and up are scaled so that rd = forward + u * right - v * up for u, v in [-1, 1]
  right: vec4f,
  up: vec4f,
  forward: vec4f,
  // xyz: direction toward the sun; w: soft-shadow sharpness, 1 / tan(sun angle)
  sun_dir: vec4f,
  // rgb: sun color times strength; w: sin^2(sun angle), for the disk
  sun_color: vec4f,
  // rgb: sky color times strength; w: AO strength
  sky: vec4f,
  // x: first vec4f of the region in accum; y, z: region size; w: debug view
  region: vec4u,
  // x: most bounces; y: clamp for indirect light, 0 for none; z: 1 to write the guides; w: 1 - cos(sun angle)
  pt: vec4f,
  // x: most sdf evaluations a path may make; z: blue noise, 0 none, 1 rotation, 2 hierarchical;
  // w: log2 of the hierarchical method's samples per pixel
  limits: vec4u,
  // x: reset seed
  misc: vec4u,
}

@group(1) @binding(0) var<uniform> frame: Frame;
@group(1) @binding(1) var<storage, read_write> accum: array<vec4f>;
// per tile: xy origin in region pixels; z: the tile's round (its sample index); w: its epoch slot
@group(1) @binding(2) var<storage, read> tiles: array<vec4u>;
// [0]: sdf evaluations this dispatch made
@group(1) @binding(3) var<storage, read_write> stats: array<atomic<u32>>;
// per tile: the reset seed it was last rendered under, so the display can tell stale tiles
@group(1) @binding(4) var<storage, read_write> tile_epoch: array<u32>;
// per pixel of the full region, two vec4f summed over its samples, for the denoiser:
// rgb: the color it reflects, w: (luminance / that color's luminance)^2; xyz: normal, w: 1 / depth
@group(1) @binding(5) var<storage, read_write> guides: array<vec4f>;
// two entries per vec4f; see energy_table.ts
@group(1) @binding(6) var<uniform> energy: array<vec4f, ${(ENERGY_SIZE * ENERGY_SIZE) / 2}>;
// the blue noise tile's ranks, two 16 bit values per word; see blue_noise.ts
@group(1) @binding(7) var<uniform> blue: array<vec4u, ${BLUE_BYTES / 16}>;`;

/** Everything a trace module declares before the scene code. */
export const TRACE_HEADER = `${PARAMS_DECL}\n${WAVELET_DECL}\n${FRAME_DECL}\n`;

/** Lines TRACE_HEADER adds; GPU message line numbers are offset by this many. */
export const TRACE_HEADER_LINES = TRACE_HEADER.split("\n").length - 1;

/** Size of Frame in bytes: eleven vec4s. */
export const FRAME_BYTES = 11 * 16;
/** Bytes per pixel of the guides buffer. */
export const GUIDE_BYTES = 32;

