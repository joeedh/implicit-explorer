import { coveredScale, pickScale, type CostEstimate, type DispatchLimits } from "./schedule_model.js";
import { makeStage, type Stage } from "./stage.js";

/** Gives up after this many dispatches, so that a view can't warm up forever. */
const MAX_DISPATCHES = 40;
/** While there's something else to render, one frame in this many warms up. */
const INTERVAL = 3;

/**
 * Measures a scene's preview kernel in a path traced view before the low stage uses it. An
 * unmeasured kernel may only run on a few tiles, so a low stage that used it at once would
 * show mostly background for the first frames. The dispatches grow in a region that's never
 * displayed. Design: docs/plans/0006 (The moving preview).
 */
export class Warmup {
  /** Set once the low stage can use the preview kernel. */
  done = false;
  /** Where its region starts in the accumulation and epoch buffers. */
  base = 0;
  epochBase = 0;

  private on = false;
  private scale = 2;
  private frames = 0;
  private dispatches = 0;
  /** Waiting for a measurement; another dispatch before it wouldn't be any larger. */
  private waiting = false;

  /** For another pipeline. */
  restart() {
    this.done = false;
    this.on = false;
    this.dispatches = 0;
    this.waiting = false;
  }

  /** Whether it has to go on. */
  get needed(): boolean {
    return this.on && !this.done;
  }

  /** Looks at what's been measured. `on` is whether the kernel is there and is of use. */
  check(on: boolean, est: CostEstimate, w: number, h: number, budgetMs: number, limits: DispatchLimits) {
    this.on = on;
    if (!on || this.done) {
      this.done &&= on;
      return;
    }
    this.scale = Math.max(2, pickScale(est, w, h, budgetMs));
    const enough = est.measurements > 1 && coveredScale(est, w, h, this.scale, limits) === this.scale;
    this.done = enough || this.dispatches >= MAX_DISPATCHES;
  }

  /** Called every frame; whether this one should warm up. */
  due(idle: boolean): boolean {
    this.frames++;
    return this.needed && !this.waiting && (idle || this.frames % INTERVAL === 0);
  }

  /** The region to render, at the scale the low stage would use. */
  stage(w: number, h: number, tile: number): Stage {
    return makeStage(Math.ceil(w / this.scale), Math.ceil(h / this.scale), this.base, this.epochBase, tile, "preview");
  }

  sent(measuring: boolean) {
    this.dispatches++;
    this.waiting = measuring;
  }

  measured() {
    this.waiting = false;
  }
}
