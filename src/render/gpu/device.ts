/**
 * Shared GPUDevice. Requests the adapter's full storage-buffer limits, because
 * per-editor accumulation buffers outgrow WebGPU's 128 MiB default on large canvases.
 */

export interface GpuInfo {
  adapter: string;
  architecture: string;
  features: string[];
  limits: Record<string, number>;
}

export interface Gpu {
  device: GPUDevice;
  format: GPUTextureFormat;
  info: GpuInfo;
}

let gpuPromise: Promise<Gpu> | undefined;

const RAISED_LIMITS = ["maxStorageBufferBindingSize", "maxBufferSize"] as const;

async function initGpu(): Promise<Gpu> {
  if (!navigator.gpu) {
    throw new Error("WebGPU is not available (navigator.gpu is undefined)");
  }

  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) {
    // also what a crashed GPU process gives until the app restarts
    throw new Error("WebGPU found no GPU adapter. If the GPU process crashed, restart the app");
  }

  const requiredLimits: Record<string, number> = {};
  for (const k of RAISED_LIMITS) {
    requiredLimits[k] = adapter.limits[k];
  }

  const requiredFeatures: GPUFeatureName[] = [];
  if (adapter.features.has("timestamp-query")) {
    requiredFeatures.push("timestamp-query");
  }

  const device = await adapter.requestDevice({ requiredLimits, requiredFeatures });

  const limits: Record<string, number> = {};
  for (const k of [...RAISED_LIMITS, "maxComputeInvocationsPerWorkgroup", "maxStorageBuffersPerShaderStage"]) {
    limits[k] = (device.limits as unknown as Record<string, number>)[k];
  }

  const info: GpuInfo = {
    adapter: `${adapter.info.vendor} ${adapter.info.device || adapter.info.description}`.trim(),
    architecture: adapter.info.architecture,
    features: [...device.features],
    limits,
  };

  device.lost.then((lost) => {
    console.error(`WebGPU device lost (${lost.reason}): ${lost.message}`);
    gpuPromise = undefined;
  });

  return { device, format: navigator.gpu.getPreferredCanvasFormat(), info };
}

/**
 * Get the shared GPU, creating it on first use, and again after a device loss or a failed
 * initialization. A failure isn't cached, so a retry really retries.
 */
export function getGpu(): Promise<Gpu> {
  gpuPromise ??= initGpu().catch((e: unknown) => {
    gpuPromise = undefined;
    throw e;
  });
  return gpuPromise;
}
