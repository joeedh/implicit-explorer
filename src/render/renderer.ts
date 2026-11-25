import type { Document } from "../core/document/document.js";
import { getGpu, type Gpu, type GpuInfo } from "./gpu/device.js";
import { GpuResources } from "./resources.js";
import { SceneManager } from "./scene.js";
import { REST_LIMIT_MS, WORST_CASE_MS, frameBudget, restBudget } from "./schedule_model.js";
import type { RenderView, ViewBudget } from "./view.js";

/** The renderer counts as active this long after the last input event or kick. */
const ACTIVE_MS = 500;
/** While active, the document is recompiled at most this often (and at once after a kick). */
const COMPILE_MS = 100;
const MAX_IN_FLIGHT = 2;
/** This many device losses within LOSS_WINDOW_MS stop the renderer until Retry. */
const MAX_LOSSES = 3;
const LOSS_WINDOW_MS = 30_000;

export type GpuState = "none" | "starting" | "ready" | "lost" | "failed";

export interface RenderStats {
  looping: boolean;
  gpu: GpuState;
  gpuError: string | undefined;
  compile: string;
  compileMs: number;
  buildMs: number;
  expandedSize: number;
  materialSize: number;
  inFlight: number;
  views: {
    kind: string;
    stage: string;
    lowKind: string;
    scale: number;
    tile: number;
    samples: number;
    target: number;
    frameMs: number;
    msPerMpx: number | undefined;
    denoise: string;
  }[];
}

/**
 * The one frame loop for every render view. It runs only while there's something to do:
 * activity (input events, caught in the capture phase because path.ux drags stop
 * propagation), kicks, views that haven't converged, work in flight or a pipeline build.
 * Design: docs/plans/0003-nodes-and-preview.md (Scheduling, Change detection, Device loss).
 */
export class Renderer {
  readonly scene = new SceneManager(() => this.kick());
  readonly views = new Set<RenderView>();
  gpuState: GpuState = "none";
  gpuError: string | undefined;
  gpuInfo: GpuInfo | undefined;

  private gpu: Gpu | undefined;
  private res: GpuResources | undefined;
  private losses: number[] = [];
  private lastActivity = -Infinity;
  private kicked = true;
  private lastCompile = -Infinity;
  private inFlight = 0;
  private looping = false;
  private lastFrame = 0;
  private rafInterval = 16.7;
  private idleFloorMs = 0;

  constructor(private readonly document: () => Document | undefined) {
    const mark = () => {
      this.lastActivity = performance.now();
      this.ensureLoop();
    };
    for (const type of ["pointerdown", "pointermove", "pointerup", "wheel", "keydown", "keyup"]) {
      window.addEventListener(type, mark, { capture: true, passive: true });
    }
  }

  /** Something changed that input events don't show: recompile now and render. */
  kick() {
    this.kicked = true;
    this.ensureLoop();
  }

  addView(view: RenderView) {
    this.views.add(view);
    if (this.res !== undefined) {
      this.attachView(view);
    }
    this.kick();
  }

  removeView(view: RenderView) {
    this.views.delete(view);
    view.detach(true);
  }

  /** Clears the loss count after "failed" and starts over. */
  retry() {
    this.losses = [];
    this.gpuState = "none";
    this.gpuError = undefined;
    this.kick();
  }

  device(): GPUDevice | undefined {
    return this.gpu?.device;
  }

  stats(): RenderStats {
    return {
      looping: this.looping,
      gpu: this.gpuState,
      gpuError: this.gpuError,
      compile: this.scene.state,
      compileMs: this.scene.compileMs,
      buildMs: this.scene.lastBuildMs,
      expandedSize: this.scene.scene?.expandedSize ?? 0,
      materialSize: this.scene.scene?.materialSize ?? 0,
      inFlight: this.inFlight,
      views: [...this.views].map((v) => ({
        kind: v.kind,
        stage: v.stage,
        lowKind: v.lowKind,
        scale: v.scale,
        tile: v.tile,
        samples: v.samples,
        target: v.target,
        frameMs: v.lastFrameMs,
        msPerMpx: v.est.msPerMpx,
        denoise: v.denoiseState,
      })),
    };
  }

  private attachView(view: RenderView) {
    try {
      view.attach(this.res!);
    } catch (e) {
      console.error(e);
    }
  }

  private ensureLoop() {
    if (!this.looping) {
      this.looping = true;
      this.lastFrame = 0;
      requestAnimationFrame((t) => this.frame(t));
    }
  }

  private async startGpu() {
    const recent = this.losses.filter((t) => performance.now() - t < LOSS_WINDOW_MS);
    if (recent.length >= MAX_LOSSES) {
      this.gpuState = "failed";
      this.gpuError ??= "The GPU was lost several times. Press Retry, or restart the app";
      return;
    }
    this.gpuState = "starting";
    try {
      const gpu = await getGpu();
      this.gpu = gpu;
      this.gpuInfo = gpu.info;
      this.res = new GpuResources(gpu);
      void gpu.device.lost.then((info) => this.onLost(gpu, info));
      this.scene.attach(this.res);
      for (const v of this.views) {
        this.attachView(v);
      }
      const floor = await this.measureIdleFloor(gpu.device);
      if (this.gpu !== gpu) {
        // lost again meanwhile; onLost has asked for another start
        return;
      }
      this.idleFloorMs = floor;
      this.gpuState = "ready";
      this.gpuError = undefined;
    } catch (e) {
      this.losses.push(performance.now());
      this.gpuState = "lost";
      this.gpuError = (e as Error).message;
      console.error(e);
      setTimeout(() => this.kick(), 1000);
    }
    this.kick();
  }

  /** Submit-to-done latency of an empty submit, subtracted from wall-clock timings. */
  private async measureIdleFloor(device: GPUDevice): Promise<number> {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      device.queue.submit([]);
      await device.queue.onSubmittedWorkDone();
      best = Math.min(best, performance.now() - t0);
    }
    return best;
  }

  private onLost(gpu: Gpu, info: GPUDeviceLostInfo) {
    if (gpu !== this.gpu) {
      return;
    }
    console.error(`WebGPU device lost (${info.reason}): ${info.message}`);
    this.losses.push(performance.now());
    this.gpu = undefined;
    this.res = undefined;
    this.scene.detach();
    for (const v of this.views) {
      v.detach(false);
    }
    this.inFlight = 0;
    this.gpuState = "lost";
    this.gpuError = `The GPU was lost (${info.reason || "unknown"}); recovering`;
    this.kick();
  }

  private frame(now: number) {
    if (this.lastFrame > 0) {
      this.rafInterval += 0.1 * (now - this.lastFrame - this.rafInterval);
    }
    this.lastFrame = now;

    if (this.gpuState === "none" || this.gpuState === "lost") {
      void this.startGpu();
    }

    const doc = this.document();
    const active = this.kicked || now - this.lastActivity < ACTIVE_MS;
    if (doc !== undefined && active) {
      const compile = this.kicked || now - this.lastCompile >= COMPILE_MS;
      if (compile) {
        this.lastCompile = now;
      }
      this.kicked = false;
      try {
        this.scene.check(doc, compile);
      } catch (e) {
        console.error(e);
      }
    }

    const budget = frameBudget(this.rafInterval);
    const res = this.res;
    if (res !== undefined && doc !== undefined && this.gpuState === "ready") {
      const rs = doc.renderSettings;
      // a submit may hold a dispatch of every view, and the cap is on the whole of it
      const worstMs = WORST_CASE_MS / Math.max(1, [...this.views].filter((v) => v.width > 0).length);
      for (const v of this.views) {
        v.update(now, rs, this.scene, { ms: budget, worstMs });
      }
      const live = this.scene.live;
      const working = [...this.views].filter((v) => v.hasWork());
      const free = this.inFlight < MAX_IN_FLIGHT;
      const trace = live !== undefined && free && working.length > 0;
      const denoise = free && [...this.views].some((v) => v.denoising);
      const rest = !active && working.every((v) => v.atRest);
      const n = Math.max(1, working.length);
      const share: ViewBudget = {
        ms: (rest ? restBudget(this.rafInterval) : budget) / n,
        worstMs: WORST_CASE_MS / n,
        restMs: rest ? REST_LIMIT_MS / n : undefined,
      };
      if (trace || denoise || [...this.views].some((v) => v.needsDisplay)) {
        const enc = res.device.createCommandEncoder();
        for (const v of this.views) {
          v.encode(enc, rs, trace ? live : undefined, share, denoise);
        }
        const t0 = performance.now();
        res.device.queue.submit([enc.finish()]);
        this.inFlight++;
        const done = res.device.queue.onSubmittedWorkDone().then(() => {
          this.inFlight = Math.max(0, this.inFlight - 1);
          this.ensureLoop();
          return Math.max(0.01, performance.now() - t0 - this.idleFloorMs);
        });
        for (const v of this.views) {
          void v.afterSubmit(done);
        }
      }
    }

    const busy =
      this.kicked ||
      now - this.lastActivity < ACTIVE_MS ||
      this.inFlight > 0 ||
      this.scene.building ||
      this.gpuState === "starting" ||
      [...this.views].some((v) => v.attached && ((this.scene.live !== undefined && !v.converged) || v.needsDisplay || v.denoising || v.warming));
    if (busy) {
      requestAnimationFrame((t) => this.frame(t));
    } else {
      this.looping = false;
    }
  }
}

let renderer: Renderer | undefined;

/** The app's renderer, created on first use. */
export function getRenderer(): Renderer {
  renderer ??= new Renderer(() => window._appstate?.document);
  return renderer;
}
