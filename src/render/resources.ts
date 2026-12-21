import { BLUE_BYTES, blueNoiseWords } from "./blue_noise.js";
import { ENERGY_BYTES, buildEnergyTable } from "./energy_table.js";
import type { Gpu } from "./gpu/device.js";
import { DENOISE_SHADER } from "./kernels/denoise.js";
import { DISPLAY_SHADER } from "./kernels/display.js";
import { WAVELET_BYTES, waveletTile } from "../graph/nodes/noise/wavelet.js";

export interface DenoisePipelines {
  layout: GPUBindGroupLayout;
  prepare: GPUComputePipeline;
  filter: GPUComputePipeline;
  finish: GPUComputePipeline;
}

/** Survives device losses, since it takes tens of ms to build. */
let energyTable: Float32Array<ArrayBuffer> | undefined;

/**
 * GPU objects shared by every view and every compile on one device: the bind group
 * layouts matching kernels/bindings.ts, one pipeline layout for all trace pipelines (a
 * layout: "auto" bind group can't be used with another pipeline), and the display
 * pipeline. Rebuilt with the device after a loss.
 */
export class GpuResources {
  readonly device: GPUDevice;
  readonly format: GPUTextureFormat;
  readonly timestamps: boolean;
  readonly paramsLayout: GPUBindGroupLayout;
  readonly viewLayout: GPUBindGroupLayout;
  readonly traceLayout: GPUPipelineLayout;
  readonly displayLayout: GPUBindGroupLayout;
  readonly displayPipeline: GPURenderPipeline;
  /** Uniform buffer of the kernels' reflection table. */
  readonly energy: GPUBuffer;
  /** Uniform buffer of the blue noise tile's ranks. */
  readonly blue: GPUBuffer;
  /** The wavelet noise's tile, bound in every params group. */
  readonly wavelet: GPUBuffer;
  /** Bound where a kernel or the display has a storage buffer it isn't using. */
  readonly unused: GPUBuffer;
  private denoise: Promise<DenoisePipelines> | undefined;

  constructor(gpu: Gpu) {
    const device = gpu.device;
    this.device = device;
    this.format = gpu.format;
    this.timestamps = device.features.has("timestamp-query");

    const C = GPUShaderStage.COMPUTE;
    this.paramsLayout = device.createBindGroupLayout({
      label: "params",
      entries: [
        { binding: 0, visibility: C, buffer: { type: "read-only-storage" } },
        { binding: 8, visibility: C, buffer: { type: "read-only-storage" } },
      ],
    });
    this.viewLayout = device.createBindGroupLayout({
      label: "view",
      entries: [
        { binding: 0, visibility: C, buffer: { type: "uniform" } },
        { binding: 1, visibility: C, buffer: { type: "storage" } },
        { binding: 2, visibility: C, buffer: { type: "read-only-storage" } },
        { binding: 3, visibility: C, buffer: { type: "storage" } },
        { binding: 4, visibility: C, buffer: { type: "storage" } },
        { binding: 5, visibility: C, buffer: { type: "storage" } },
        { binding: 6, visibility: C, buffer: { type: "uniform" } },
        { binding: 7, visibility: C, buffer: { type: "uniform" } },
      ],
    });
    this.traceLayout = device.createPipelineLayout({ label: "trace", bindGroupLayouts: [this.paramsLayout, this.viewLayout] });

    const F = GPUShaderStage.FRAGMENT;
    this.displayLayout = device.createBindGroupLayout({
      label: "display",
      entries: [
        { binding: 0, visibility: F, buffer: { type: "uniform" } },
        { binding: 1, visibility: F, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: F, buffer: { type: "read-only-storage" } },
        { binding: 3, visibility: F, buffer: { type: "read-only-storage" } },
      ],
    });
    const module = device.createShaderModule({ label: "display", code: DISPLAY_SHADER });
    this.displayPipeline = device.createRenderPipeline({
      label: "display",
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.displayLayout] }),
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: [{ format: this.format }] },
      primitive: { topology: "triangle-list" },
    });

    const U = GPUBufferUsage;
    energyTable ??= buildEnergyTable();
    this.energy = device.createBuffer({ label: "energy", size: ENERGY_BYTES, usage: U.UNIFORM | U.COPY_DST });
    device.queue.writeBuffer(this.energy, 0, energyTable);
    this.blue = device.createBuffer({ label: "blue noise", size: BLUE_BYTES, usage: U.UNIFORM | U.COPY_DST });
    device.queue.writeBuffer(this.blue, 0, blueNoiseWords());
    this.wavelet = device.createBuffer({ label: "wavelet tile", size: WAVELET_BYTES, usage: U.STORAGE | U.COPY_DST });
    device.queue.writeBuffer(this.wavelet, 0, waveletTile());
    this.unused = device.createBuffer({ label: "unused", size: 32, usage: U.STORAGE });
  }

  /** The denoiser's pipelines, built on first use. */
  denoisePipelines(): Promise<DenoisePipelines> {
    this.denoise ??= this.buildDenoise();
    return this.denoise;
  }

  private async buildDenoise(): Promise<DenoisePipelines> {
    const device = this.device;
    const C = GPUShaderStage.COMPUTE;
    const types: GPUBufferBindingType[] = ["uniform", "read-only-storage", "read-only-storage", "read-only-storage", "storage", "storage"];
    const layout = device.createBindGroupLayout({
      label: "denoise",
      entries: types.map((type, binding) => ({ binding, visibility: C, buffer: { type } })),
    });
    const module = device.createShaderModule({ label: "denoise", code: DENOISE_SHADER });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const make = (entryPoint: string) =>
      device.createComputePipelineAsync({ label: `denoise ${entryPoint}`, layout: pipelineLayout, compute: { module, entryPoint } });
    const [prepare, filter, finish] = await Promise.all([make("prepare"), make("filter_pass"), make("finish")]);
    return { layout, prepare, filter, finish };
  }
}
