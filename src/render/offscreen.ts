import type { Document } from "../core/document/document.js";
import type { DebugView } from "../core/document/render_enums.js";
import type { RenderSettings } from "../core/document/render_settings.js";
import type { NodeMessage } from "../graph/codegen/index.js";
import type { OrbitCamera } from "./camera.js";
import { getGpu, type Gpu } from "./gpu/device.js";
import { kernelKind } from "./kernel_kind.js";
import { GpuResources } from "./resources.js";
import { SceneManager } from "./scene.js";
import { REST_LIMIT_MS, WORST_CASE_MS } from "./schedule_model.js";
import { RenderView, type ViewBudget } from "./view.js";

/** GPU time per dispatch. The app's own views share the GPU, so it's what they'd use. */
const FRAME_MS = 12;

/** One picture of a document. */
export interface Picture {
  camera: OrbitCamera;
  debugView: DebugView;
}

/** A scene that can't be drawn, with what the codegen or the shader compiler said about it. */
export class SceneError extends Error {
  constructor(readonly messages: NodeMessage[]) {
    super(messages.map((m) => m.message).join("; "));
  }
}

/** Runs GPU work, and fails if the GPU found something wrong with it. The work can't wait for anything. */
async function watched(device: GPUDevice, work: () => void) {
  device.pushErrorScope("out-of-memory");
  device.pushErrorScope("validation");
  let scopes: Promise<GPUError | null>[] = [];
  try {
    work();
  } finally {
    // popping fails on a lost device, which render() notices by itself
    scopes = [device.popErrorScope(), device.popErrorScope()].map((p) => p.catch(() => null));
  }
  const [invalid, memory] = await Promise.all(scopes);
  if (memory !== null) {
    throw new Error("The GPU has too little memory for these pictures");
  }
  if (invalid !== null) {
    throw new Error(`The GPU refused the work: ${invalid.message}`);
  }
}

/**
 * Renders documents into canvases that aren't on the page, for tools that drive the app. It has its own
 * scene, views and settings, so the open document, its cameras and its samples stay as they are.
 *
 * It doesn't wait for animation frames, which stop in a hidden window. Its loop goes on when the GPU
 * is done with a submit or a pipeline is built.
 */
export class OffscreenRenderer {
  private gpu: Gpu | undefined;
  private res: GpuResources | undefined;
  private built: (() => void) | undefined;
  private scene = this.newScene();

  private newScene(): SceneManager {
    return new SceneManager(() => this.built?.());
  }

  private async start(): Promise<GpuResources> {
    const gpu = await getGpu();
    if (this.gpu !== gpu || this.res === undefined) {
      this.gpu = gpu;
      this.res = new GpuResources(gpu);
      this.scene.attach(this.res);
    }
    return this.res;
  }

  /**
   * Renders pictures of one document until each has all its samples, then hands them to draw. A canvas
   * only holds its picture during that call. `check` runs now and then, and stops it by throwing.
   */
  async render(doc: Document, pictures: readonly Picture[], width: number, height: number, check: () => void, draw: (canvas: HTMLCanvasElement, index: number) => void) {
    // debug views need the preview kernel even when the others are path traced
    const settings = pictures.map((p) => Object.assign(doc.renderSettings.copy(), { debugView: p.debugView }));
    const kinds = [...new Set(settings.map(kernelKind))];
    try {
      const res = await this.start();
      const { device } = res;
      // the views count samples whether or not the GPU still makes them
      const lost = device.lost.then((info): never => {
        throw new Error(`The GPU was lost (${info.reason || "unknown"}) while drawing`);
      });
      lost.catch(() => {});
      const alive = <T>(p: Promise<T>): Promise<T> => Promise.race([lost, p]);
      for (const kind of kinds) {
        const all = pictures.map((_, i) => i).filter((i) => kernelKind(settings[i]) === kind);
        doc.renderSettings = settings[all[0]];
        await alive(this.build(doc, check));
        const views = all.map((i) => ({ index: i, rs: settings[i], view: this.view(res, pictures[i].camera, width, height) }));
        try {
          await alive(this.trace(res, views, check));
          for (const { view, rs, index } of views) {
            const shown = watched(device, () => {
              view.needsDisplay = true;
              const enc = device.createCommandEncoder();
              view.encode(enc, rs, undefined, { ms: 0, worstMs: 0 }, false);
              device.queue.submit([enc.finish()]);
              draw(view.host.canvas, index);
            });
            await alive(shown);
          }
        } finally {
          await device.queue.onSubmittedWorkDone().catch(() => {});
          views.forEach(({ view }) => view.detach(true));
        }
      }
    } catch (e) {
      // so that a scene that failed is tried again next time
      this.scene.detach();
      this.scene = this.newScene();
      this.gpu = this.res = undefined;
      throw e;
    }
  }

  private view(res: GpuResources, camera: OrbitCamera, width: number, height: number): RenderView {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const view = new RenderView({ canvas, camera });
    view.attach(res);
    return view;
  }

  /** Compiles a document and waits for the pipeline its settings ask for. */
  private async build(doc: Document, check: () => void) {
    const { scene } = this;
    const kind = kernelKind(doc.renderSettings);
    scene.check(doc, true);
    while (scene.live?.hash !== scene.scene?.hash || scene.live?.kind !== kind) {
      check();
      const errors = scene.messages().filter((m) => !m.warning);
      if (errors.length > 0) {
        throw new SceneError(errors);
      }
      // the timer is for `check`, in case the build never ends
      await new Promise<void>((resolve) => {
        this.built = resolve;
        setTimeout(resolve, 500);
      });
      scene.check(doc, false);
    }
    const errors = scene.messages().filter((m) => !m.warning);
    if (errors.length > 0) {
      throw new SceneError(errors);
    }
  }

  private async trace(res: GpuResources, views: { view: RenderView; rs: RenderSettings }[], check: () => void) {
    const { device } = res;
    for (;;) {
      check();
      const now = performance.now();
      const worstMs = WORST_CASE_MS / views.length;
      await watched(device, () => views.forEach(({ view, rs }) => view.update(now, rs, this.scene, { ms: FRAME_MS, worstMs })));
      const working = views.filter(({ view }) => view.hasWork());
      if (working.length === 0 && views.every(({ view }) => view.converged && !view.denoising)) {
        return;
      }
      const n = Math.max(1, working.length);
      const rest = working.every(({ view }) => view.atRest);
      const share: ViewBudget = { ms: FRAME_MS / n, worstMs: WORST_CASE_MS / n, restMs: rest ? REST_LIMIT_MS / n : undefined };
      const t0 = performance.now();
      const submitted = watched(device, () => {
        const enc = device.createCommandEncoder();
        views.forEach(({ view, rs }) => view.encode(enc, rs, this.scene.live, share, true));
        device.queue.submit([enc.finish()]);
      });
      const done = device.queue.onSubmittedWorkDone().then(() => Math.max(0.01, performance.now() - t0));
      await Promise.all([submitted, done, ...views.map(({ view }) => view.afterSubmit(done))]);
    }
  }
}
