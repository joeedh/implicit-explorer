import { denoiseSteps, sameKey, sameSamples, type DenoiseKey, type DenoiseStep } from "./denoise_model.js";
import { DENOISE_BYTES } from "./kernels/denoise.js";
import type { DenoisePipelines, GpuResources } from "./resources.js";

export type DenoiseState = "off" | "running" | "done" | "failed";

/** The sample buffers a run reads. */
export interface DenoiseInput {
  w: number;
  h: number;
  accum: GPUBuffer;
  guides: GPUBuffer;
}

interface Buffers {
  work: [GPUBuffer, GPUBuffer];
  result: GPUBuffer;
  /** Indexed by the working buffer that is read. */
  groups: [GPUBindGroup, GPUBindGroup];
  pipelines: DenoisePipelines;
}

/**
 * One view's denoiser. The view calls want() once per frame with the key of the image it
 * would like denoised, then encode(), which records one dispatch. A key for other samples
 * drops the result and any run in progress. A key that only changes the exposure starts a
 * new run, and the old result stays valid until that's done.
 */
export class Denoiser {
  private uniforms: GPUBuffer;
  private buffers: Buffers | undefined;
  private allocating = false;
  private failed = false;
  private wanted: DenoiseKey | undefined;
  private running: DenoiseKey | undefined;
  private steps: DenoiseStep[] = [];
  private done: DenoiseKey | undefined;
  private released = false;

  constructor(
    private readonly res: GpuResources,
    private readonly input: DenoiseInput,
    /** Called when buffers are ready, so that the frame loop wakes up. */
    private readonly wake: () => void
  ) {
    this.uniforms = res.device.createBuffer({ label: "denoise", size: DENOISE_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  }

  release() {
    this.released = true;
    this.uniforms.destroy();
    this.freeBuffers();
  }

  private freeBuffers() {
    for (const b of this.buffers === undefined ? [] : [...this.buffers.work, this.buffers.result]) {
      b.destroy();
    }
    this.buffers = undefined;
  }

  /** The finished image, for the display pass, if it shows the samples in key. */
  resultFor(key: DenoiseKey): GPUBuffer | undefined {
    return sameSamples(this.done, key) ? this.buffers?.result : undefined;
  }

  /** Asks for the image with this key, or for none. */
  want(key: DenoiseKey | undefined) {
    this.wanted = key;
    if (key === undefined) {
      this.running = undefined;
      return;
    }
    if (!sameSamples(this.done, key)) {
      this.done = undefined;
    }
    if (sameKey(this.done, key) || this.failed) {
      this.running = undefined;
    } else if (!sameKey(this.running, key)) {
      this.running = key;
      this.steps = denoiseSteps(this.input.w, this.input.h);
      void this.allocate();
    }
  }

  get busy(): boolean {
    return this.running !== undefined;
  }

  get state(): DenoiseState {
    if (this.wanted === undefined) {
      return "off";
    }
    return this.failed ? "failed" : this.running !== undefined ? "running" : "done";
  }

  private async allocate() {
    if (this.buffers !== undefined || this.allocating) {
      return;
    }
    this.allocating = true;
    const { device } = this.res;
    const { w, h, accum, guides } = this.input;
    try {
      const pipelines = await this.res.denoisePipelines();
      if (this.released) {
        return;
      }
      device.pushErrorScope("out-of-memory");
      device.pushErrorScope("validation");
      const make = (label: string, bytes: number) =>
        device.createBuffer({ label, size: w * h * bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const work: [GPUBuffer, GPUBuffer] = [make("denoise a", 16), make("denoise b", 16)];
      const result = make("denoised", 8);
      const group = (from: 0 | 1) =>
        device.createBindGroup({
          layout: pipelines.layout,
          entries: [this.uniforms, accum, guides, work[from], work[1 - from], result].map((buffer, binding) => ({ binding, resource: { buffer } })),
        });
      this.buffers = { work, result, groups: [group(0), group(1)], pipelines };
      const errors = await Promise.all([device.popErrorScope(), device.popErrorScope()]);
      const error = errors.find((e) => e !== null);
      if (error) {
        throw new Error(error.message);
      }
      if (this.released) {
        this.freeBuffers();
      }
    } catch (e) {
      console.error("The denoiser couldn't start:", e);
      this.failed = true;
      this.running = undefined;
      this.freeBuffers();
    } finally {
      this.allocating = false;
      this.wake();
    }
  }

  /** Records the run's next dispatch; returns whether that finished a run. */
  encode(enc: GPUCommandEncoder): boolean {
    const b = this.buffers;
    const step = this.steps[0];
    if (b === undefined || this.allocating || this.running === undefined || step === undefined) {
      return false;
    }
    this.steps.shift();
    const { w, h } = this.input;
    const data = new ArrayBuffer(DENOISE_BYTES);
    new Uint32Array(data).set([w, h, step.spacing, step.y0]);
    new Float32Array(data).set([16 * Math.pow(2, -this.running.exposure)], 4);
    this.res.device.queue.writeBuffer(this.uniforms, 0, data);
    const pass = enc.beginComputePass({ label: `denoise ${step.stage}` });
    pass.setPipeline(b.pipelines[step.stage]);
    pass.setBindGroup(0, b.groups[step.from]);
    pass.dispatchWorkgroups(Math.ceil(w / 8), Math.ceil((step.y1 - step.y0) / 8));
    pass.end();
    if (this.steps.length > 0) {
      return false;
    }
    this.done = this.running;
    this.running = undefined;
    return true;
  }
}
