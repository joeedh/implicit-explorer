import type { Gpu } from "./gpu/device.js";
import { DISPLAY_SHADER } from "./kernels/display.js";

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

  constructor(gpu: Gpu) {
    const device = gpu.device;
    this.device = device;
    this.format = gpu.format;
    this.timestamps = device.features.has("timestamp-query");

    const C = GPUShaderStage.COMPUTE;
    this.paramsLayout = device.createBindGroupLayout({
      label: "params",
      entries: [{ binding: 0, visibility: C, buffer: { type: "read-only-storage" } }],
    });
    this.viewLayout = device.createBindGroupLayout({
      label: "view",
      entries: [
        { binding: 0, visibility: C, buffer: { type: "uniform" } },
        { binding: 1, visibility: C, buffer: { type: "storage" } },
        { binding: 2, visibility: C, buffer: { type: "read-only-storage" } },
        { binding: 3, visibility: C, buffer: { type: "storage" } },
        { binding: 4, visibility: C, buffer: { type: "storage" } },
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
  }
}
