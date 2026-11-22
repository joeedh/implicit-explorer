import type { Document } from "../core/document/document.js";
import { compileDocument, writeParams, type CompiledScene, type NodeMessage } from "../graph/codegen/index.js";
import { TRACE_HEADER, TRACE_HEADER_LINES } from "./kernels/bindings.js";
import { PREVIEW_KERNEL } from "./kernels/preview.js";
import type { GpuResources } from "./resources.js";

/** The pipeline currently rendering, with the params buffer laid out for it. */
export interface LivePipeline {
  hash: string;
  pipeline: GPUComputePipeline;
  params: GPUBuffer;
  paramsGroup: GPUBindGroup;
  /** Bumps whenever a new pipeline goes live; views reset their cost estimates on it. */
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
 * the app is active: it recompiles when asked, starts a pipeline build when the code
 * changed, and uploads params when their values did. See docs/plans/0003 (Change
 * detection) for why an equal-hash compile still replaces the scene.
 */
export class SceneManager {
  /** The latest compile. Its slots point at the current Node objects. */
  scene: CompiledScene | undefined;
  live: LivePipeline | undefined;
  /** Bumps when what the views render changed: a new pipeline or new param values. */
  version = 0;
  /** Bumps on every compile, so editors know to refresh their message badges. */
  compileSerial = 0;
  compileMs = 0;
  lastBuildMs = 0;
  buildError: string | undefined;

  private res: GpuResources | undefined;
  private liveScene: CompiledScene | undefined;
  private building: { gen: number; hash: string } | undefined;
  /** A hash whose build failed; it isn't retried until the code changes. */
  private failedHash: string | undefined;
  private gen = 0;
  private serial = 0;
  private gpuMessages: { hash: string; items: GpuMessage[] } | undefined;
  private scratch = new Float32Array(4);
  private uploaded = new Uint32Array(0);

  constructor(private readonly onSettled: () => void) {}

  get state(): CompileState {
    return this.building !== undefined ? "compiling" : this.buildError !== undefined ? "error" : "idle";
  }

  attach(res: GpuResources) {
    this.res = res;
    this.failedHash = undefined;
    this.live = undefined;
    this.liveScene = undefined;
    this.building = undefined;
    this.uploaded = new Uint32Array(0);
  }

  /** Forgets every GPU object; called on device loss. A later attach rebuilds. */
  detach() {
    this.res = undefined;
    this.live = undefined;
    this.liveScene = undefined;
    this.building = undefined;
    this.gen++;
  }

  /** Compiles (when compile is set) and syncs params; returns whether the render changed. */
  check(doc: Document, compile: boolean): boolean {
    if (compile || this.scene === undefined) {
      const t0 = performance.now();
      const s = compileDocument(doc);
      this.compileMs = performance.now() - t0;
      this.scene = s;
      this.compileSerial++;
      if (this.live !== undefined && s.hash === this.live.hash) {
        this.liveScene = s;
      }
      const known = s.hash === this.live?.hash || s.hash === this.building?.hash || s.hash === this.failedHash;
      if (this.res !== undefined && !known) {
        void this.build(s, this.res);
      }
    }
    return this.syncParams();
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

  private async build(scene: CompiledScene, res: GpuResources) {
    const gen = ++this.gen;
    this.building = { gen, hash: scene.hash };
    const t0 = performance.now();
    const device = res.device;
    try {
      const module = device.createShaderModule({ label: `scene ${scene.hash}`, code: `${TRACE_HEADER}${scene.wgsl}${PREVIEW_KERNEL}` });
      const info = await module.getCompilationInfo();
      if (gen !== this.gen) {
        return;
      }
      const sceneLines = scene.lineNodes.length - 1;
      const items = info.messages
        .filter((m) => m.type !== "info")
        .map((m) => {
          const line = m.lineNum - TRACE_HEADER_LINES;
          return { sceneLine: line >= 1 && line <= sceneLines ? line : undefined, text: m.message, warning: m.type === "warning" };
        });
      this.gpuMessages = { hash: scene.hash, items };
      for (const m of items.filter((x) => x.sceneLine === undefined)) {
        console.error(`renderer kernel: ${m.text}`);
      }
      if (items.some((m) => !m.warning)) {
        this.buildError = "The shader didn't compile";
        this.failedHash = scene.hash;
        return;
      }

      const pipeline = await device.createComputePipelineAsync({
        label: `trace ${scene.hash}`,
        layout: res.traceLayout,
        compute: { module, entryPoint: "trace" },
      });
      if (gen !== this.gen || res !== this.res) {
        return;
      }
      const params = device.createBuffer({
        label: "params",
        size: Math.max(1, scene.paramCount) * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      const paramsGroup = device.createBindGroup({ layout: res.paramsLayout, entries: [{ binding: 0, resource: { buffer: params } }] });
      const old = this.live;
      if (old !== undefined) {
        // frames in flight may still read the old buffer
        void device.queue.onSubmittedWorkDone().then(() => old.params.destroy());
      }
      this.live = { hash: scene.hash, pipeline, params, paramsGroup, serial: ++this.serial };
      this.liveScene = this.scene?.hash === scene.hash ? this.scene : scene;
      this.uploaded = new Uint32Array(0);
      this.buildError = undefined;
      this.failedHash = undefined;
      this.lastBuildMs = performance.now() - t0;
      this.syncParams();
      this.version++;
    } catch (e) {
      if (gen === this.gen) {
        this.buildError = `The shader didn't build: ${(e as Error).message}`;
        this.failedHash = scene.hash;
        console.error(e);
      }
    } finally {
      if (gen === this.gen) {
        this.building = undefined;
      }
      this.onSettled();
    }
  }

  /**
   * Codegen messages, plus GPU compile messages mapped to nodes through the latest compile.
   * GPU messages come from the build of one hash and are only shown while it's current.
   */
  messages(): NodeMessage[] {
    const out: NodeMessage[] = [...(this.scene?.messages ?? [])];
    const scene = this.scene;
    if (scene !== undefined && this.gpuMessages?.hash === scene.hash) {
      for (const m of this.gpuMessages.items) {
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
