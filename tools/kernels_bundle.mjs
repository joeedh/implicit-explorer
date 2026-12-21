/** Bundles the renderer's kernels from source, so the GPU tools check what the app runs. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import esbuild from "esbuild";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const ENTRY = `
export { TRACE_HEADER, TRACE_HEADER_LINES, FRAME_BYTES, GUIDE_BYTES } from "./src/render/kernels/bindings.ts";
export { PREVIEW_KERNEL } from "./src/render/kernels/preview.ts";
export { PATH_KERNEL } from "./src/render/kernels/path.ts";
export { DENOISE_SHADER, DENOISE_BYTES } from "./src/render/kernels/denoise.ts";
export { denoiseSteps } from "./src/render/denoise_model.ts";
export { ENERGY_BYTES, buildEnergyTable, ggxEnergy } from "./src/render/energy_table.ts";
export { BLUE_BYTES, blueNoiseWords } from "./src/render/blue_noise.ts";
export { maxIterations } from "./src/render/schedule_model.ts";
export { FrameUniforms } from "./src/render/frame_uniforms.ts";
export { prelude, PARAMS_DECL, WAVELET_DECL } from "./src/graph/codegen/prelude.ts";
export { DualWgsl } from "./src/graph/codegen/dual_prelude.ts";
export { helperPrelude } from "./src/graph/expr/builtins.ts";
export { WAVELET_BYTES, waveletTile } from "./src/graph/nodes/noise/wavelet.ts";
export { waveletSlopeBound } from "./src/graph/nodes/noise/wavelet_bound.ts";
export { CLAMP_Q, NoiseStyle, OCTAVE_OFFSET } from "./src/graph/nodes/noise/common.ts";
export { BASIS_SLOPE, OCTAVES_HEAD, latticeModule, latticeNoise, latticeNoiseGrad } from "./src/graph/nodes/noise/lattice.ts";
export { CELLS_MAX_JITTER, cellsHelper } from "./src/graph/nodes/noise/cells.ts";
export { sparseGradHelper, sparseHelper } from "./src/graph/nodes/noise/sparse.ts";
export { erodedGradHelper, erodedHelper } from "./src/graph/nodes/noise/warp.ts";
`;

export async function loadKernels() {
  const out = await esbuild.build({
    stdin: { contents: ENTRY, resolveDir: repoRoot, loader: "ts" },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    logLevel: "error",
  });
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
}
