import type { Document } from "../core/document/document.js";
import { compileDocument, writeParams, type CompiledScene, type NodeMessage } from "../graph/codegen/index.js";
import { kernelKind, type KernelKind } from "./kernel_kind.js";
import { TRACE_HEADER, TRACE_HEADER_LINES } from "./kernels/bindings.js";
import { PATH_KERNEL } from "./kernels/path.js";
import { PREVIEW_KERNEL } from "./kernels/preview.js";
import { PipelineCache } from "./pipeline_cache.js";
import type { GpuResources } from "./resources.js";

const KERNELS: Record<KernelKind, string> = { preview: PREVIEW_KERNEL, path: PATH_KERNEL };

/** The params buffer, which a scene's pipelines share. */
interface SceneParams {
  params: GPUBuffer;
  paramsGroup: GPUBindGroup;
}

/** The pipeline currently rendering, with the params buffer laid out for it. */
export interface LivePipeline extends SceneParams {
  hash: string;
  kind: KernelKind;
  pipeline: GPUComputePipeline;
  /** The same scene's preview kernel, with which a path traced view renders while it changes. */
  preview: GPUComputePipeline | undefined;
  /** Whether the scene has subsurface scattering: a path's worst case is longer. */
  sss: boolean;
  /** Bumps whenever another pipeline goes live; views reset their cost estimates on it. */
  serial: number;
}

interface GpuMessage {
  /** 1-based line in the scene's wgsl, or undefined when it's outside the scene. */
  sceneLine: number | undefined;
  text: string;
  warning: boolean;
}

export type CompileState = "idle" | "compiling" | "error";

/**
 * Turns the document into a live trace pipeline. check() runs from the render loop while
 * the app is active: it recompiles when asked, starts a pipeline build when the code or the
 * kernel changed, and uploads params when their values did. See docs/plans/0003 (Change
 * detection) for why an equal-hash compile still replaces the scene. Until the wanted
 * pipeline is ready, the old one keeps rendering.
 */
export class SceneManager {
  /** The latest compile. Its slots point at the current Node objects. */
  scene: CompiledScene | undefined;
  live: LivePipeline | undefined;
  /** Bumps when what the views render changed: another pipeline or new param values. */
  version = 0;
  /** Bumps on every compile, so editors know to refresh their message badges. */
  compileSerial = 0;
  compileMs = 0;
  lastBuildMs = 0;

  private res: GpuResources | undefined;
  private liveScene: CompiledScene | undefined;
  private serial = 0;
  private gpuMessages: Partial<Record<KernelKind, { hash: string; items: GpuMessage[] }>> = {};
  private scratch = new Float32Array(4);
  private uploaded = new Uint32Array(0);
  private readonly cache = new PipelineCache<SceneParams, GPUComputePipeline>((s) => {
    // frames in flight may still read the buffer
    void this.res?.device.queue.onSubmittedWorkDone().then(() => s.params.destroy());
  });

  constructor(private readonly onSettled: () => void) {}

  get state(): CompileState {
    return this.cache.state === "building" ? "compiling" : this.cache.error !== undefined ? "error" : "idle";
  }

  /** Whether a build is running, for this kernel or another one. */
  get building(): boolean {
    return this.cache.busy;
  }

  get buildError(): string | undefined {
    return this.cache.error;
  }

  attach(res: GpuResources) {
    this.detach();
    this.res = res;
  }

  /** Forgets every GPU object; called on device loss. A later attach rebuilds. */
  detach() {
    this.res = undefined;
    this.live = undefined;
    this.liveScene = undefined;
    this.uploaded = new Uint32Array(0);
    this.cache.clear();
  }

  /** Compiles (when compile is set) and syncs params; returns whether the render changed. */
  check(doc: Document, compile: boolean): boolean {
    let s = this.scene;
    if (compile || s === undefined) {
      const t0 = performance.now();
      s = compileDocument(doc);
      this.compileMs = performance.now() - t0;
      this.scene = s;
      this.compileSerial++;
      if (this.live !== undefined && s.hash === this.live.hash) {
        this.liveScene = s;
      }
    }
    if (this.res !== undefined) {
      const state = this.cache.want(s.hash, kernelKind(doc.renderSettings));
      if (state === "missing") {
        void this.build(s, this.res, this.cache.kind);
      } else if (state === "ready") {
        this.activate();
        if (this.cache.kind === "path" && this.cache.stateOf("preview") === "missing") {
          void this.build(s, this.res, "preview");
        }
      }
    }
    return this.syncParams();
  }

  private activate() {
    const next = this.cache.activate();
    if (next === undefined) {
      if (this.live !== undefined) {
        this.live.preview = this.cache.livePipeline("preview");
      }
      return;
    }
    if (next.hash !== this.live?.hash) {
      this.uploaded = new Uint32Array(0);
      this.liveScene = this.scene;
    }
    const preview = this.cache.livePipeline("preview");
    const sss = (this.liveScene ?? this.scene)?.subsurface ?? false;
    this.live = { hash: next.hash, kind: next.kind, pipeline: next.pipeline, preview, ...next.shared, sss, serial: ++this.serial };
    this.version++;
  }

  private syncParams(): boolean {
    const live = this.live;
    const scene = this.liveScene;
    if (live === undefined || scene === undefined || this.res === undefined) {
      return false;
    }
    const n = Math.max(1, scene.paramCount) * 4;
    if (this.scratch.length !== n) {
      this.scratch = new Float32Array(n);
    }
    writeParams(scene, this.scratch);
    // compared as bits, so a NaN param doesn't look changed on every frame
    const bits = new Uint32Array(this.scratch.buffer);
    if (bits.length === this.uploaded.length && bits.every((b, i) => b === this.uploaded[i])) {
      return false;
    }
    this.res.device.queue.writeBuffer(live.params, 0, this.scratch);
    this.uploaded = bits.slice();
    this.version++;
    return true;
  }

  private async build(scene: CompiledScene, res: GpuResources, kind: KernelKind) {
    const job = this.cache.start(kind);
    const t0 = performance.now();
    const device = res.device;
    const label = `${job.kind} ${job.hash}`;
    try {
      const module = device.createShaderModule({ label, code: `${TRACE_HEADER}${scene.wgsl}${KERNELS[job.kind]}` });
      const info = await module.getCompilationInfo();
      if (!this.cache.current(job)) {
        return;
      }
      const sceneLines = scene.lineNodes.length - 1;
      const items = info.messages
        .filter((m) => m.type !== "info")
        .map((m) => {
          const line = m.lineNum - TRACE_HEADER_LINES;
          return { sceneLine: line >= 1 && line <= sceneLines ? line : undefined, text: m.message, warning: m.type === "warning" };
        });
      this.gpuMessages[job.kind] = { hash: job.hash, items };
      for (const m of items.filter((x) => x.sceneLine === undefined)) {
        console.error(`renderer kernel: ${m.text}`);
      }
      if (items.some((m) => !m.warning)) {
        this.cache.fail(job, "The shader didn't compile");
        return;
      }

      const pipeline = await device.createComputePipelineAsync({ label, layout: res.traceLayout, compute: { module, entryPoint: "trace" } });
      if (!this.cache.current(job)) {
        return;
      }
      this.cache.finish(job, pipeline, () => {
        const params = device.createBuffer({
          label: "params",
          size: Math.max(1, scene.paramCount) * 16,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        const paramsGroup = device.createBindGroup({
          layout: res.paramsLayout,
          entries: [
            { binding: 0, resource: { buffer: params } },
            { binding: 8, resource: { buffer: res.wavelet } },
          ],
        });
        return { params, paramsGroup };
      });
      if (job.kind === this.cache.kind) {
        this.lastBuildMs = performance.now() - t0;
      }
      this.activate();
      this.syncParams();
    } catch (e) {
      if (this.cache.current(job)) {
        this.cache.fail(job, `The shader didn't build: ${(e as Error).message}`);
        console.error(e);
      }
    } finally {
      this.onSettled();
    }
  }

  /**
   * Codegen messages, plus GPU compile messages mapped to nodes through the latest compile.
   * GPU messages come from one build and are only shown while that's the wanted one.
   */
  messages(): NodeMessage[] {
    const out: NodeMessage[] = [...(this.scene?.messages ?? [])];
    const scene = this.scene;
    const gpu = this.gpuMessages[this.cache.kind];
    if (scene !== undefined && gpu?.hash === scene.hash) {
      for (const m of gpu.items) {
        const node = m.sceneLine !== undefined ? scene.lineNodes[m.sceneLine] : undefined;
        const text = node !== undefined ? `Shader compiler: ${m.text}` : `Internal renderer error: ${m.text}`;
        out.push({ node, message: text, warning: m.warning });
      }
    }
    if (this.buildError !== undefined && !out.some((m) => !m.warning)) {
      out.push({ node: undefined, message: this.buildError, warning: false });
    }
    return out;
  }
}
