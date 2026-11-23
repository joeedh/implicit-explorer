import type { KernelKind } from "./kernel_kind.js";

/** What the renderer should do about the pipeline it wants. */
export type WantedState = "ready" | "building" | "failed" | "missing";

/**
 * Tracks the trace pipelines of the scene that's live and of the one that's wanted: which
 * are built, building or failed. A scene is named by its code's hash, and has one pipeline
 * per kernel. Kept free of GPU objects so tests can run it; S is what a scene's pipelines
 * share (its params buffer) and P a pipeline. Design: docs/plans/0005 (Renderer changes).
 */
export class PipelineCache<S, P> {
  hash = "";
  kind: KernelKind = "preview";
  /** The scene and kernel that render now. */
  live: { hash: string; kind: KernelKind } | undefined;

  private readonly scenes = new Map<string, { shared: S; pipelines: Map<KernelKind, P> }>();
  private readonly building = new Map<string, symbol>();
  private readonly failures = new Map<string, string>();

  constructor(private readonly free: (shared: S) => void) {}

  private static key(hash: string, kind: KernelKind): string {
    return `${kind}:${hash}`;
  }

  /** Names the pipeline that should render, and forgets what neither it nor the live one needs. */
  want(hash: string, kind: KernelKind): WantedState {
    this.hash = hash;
    this.kind = kind;
    this.prune();
    return this.state;
  }

  get state(): WantedState {
    return this.stateOf(this.kind);
  }

  /** The state of another kernel of the wanted scene. */
  stateOf(kind: KernelKind): WantedState {
    const key = PipelineCache.key(this.hash, kind);
    if (this.scenes.get(this.hash)?.pipelines.has(kind)) {
      return "ready";
    }
    return this.building.has(key) ? "building" : this.failures.has(key) ? "failed" : "missing";
  }

  /** Why the wanted pipeline can't be built, if it can't. */
  get error(): string | undefined {
    return this.failures.get(PipelineCache.key(this.hash, this.kind));
  }

  /** Whether any build that can still be used is running. */
  get busy(): boolean {
    return this.building.size > 0;
  }

  private useful(hash: string): boolean {
    return hash === this.hash || hash === this.live?.hash;
  }

  private prune() {
    for (const [hash, s] of this.scenes) {
      if (!this.useful(hash)) {
        this.scenes.delete(hash);
        this.free(s.shared);
      }
    }
    for (const map of [this.building, this.failures]) {
      for (const key of map.keys()) {
        const hash = key.slice(key.indexOf(":") + 1);
        // an old failure is forgotten, so coming back to that code tries again
        if (map === this.failures ? hash !== this.hash : !this.useful(hash)) {
          map.delete(key);
        }
      }
    }
  }

  /** Registers a build for the wanted scene. The token says later whether it's still of use. */
  start(kind = this.kind): { hash: string; kind: KernelKind; token: symbol } {
    const token = Symbol();
    this.building.set(PipelineCache.key(this.hash, kind), token);
    return { hash: this.hash, kind, token };
  }

  /** A kernel of the live scene, if it's built. */
  livePipeline(kind: KernelKind): P | undefined {
    return this.live === undefined ? undefined : this.scenes.get(this.live.hash)?.pipelines.get(kind);
  }

  /** False when the build's result would be thrown away. */
  current(b: { hash: string; kind: KernelKind; token: symbol }): boolean {
    return this.building.get(PipelineCache.key(b.hash, b.kind)) === b.token;
  }

  finish(b: { hash: string; kind: KernelKind; token: symbol }, pipeline: P, shared: () => S) {
    if (!this.current(b)) {
      return;
    }
    this.building.delete(PipelineCache.key(b.hash, b.kind));
    let scene = this.scenes.get(b.hash);
    if (scene === undefined) {
      scene = { shared: shared(), pipelines: new Map() };
      this.scenes.set(b.hash, scene);
    }
    scene.pipelines.set(b.kind, pipeline);
  }

  fail(b: { hash: string; kind: KernelKind; token: symbol }, message: string) {
    if (this.current(b)) {
      this.building.delete(PipelineCache.key(b.hash, b.kind));
      this.failures.set(PipelineCache.key(b.hash, b.kind), message);
    }
  }

  /** Makes the wanted pipeline live, if it's ready and isn't already; returns it if so. */
  activate(): { hash: string; kind: KernelKind; shared: S; pipeline: P } | undefined {
    const { hash, kind } = this;
    const scene = this.scenes.get(hash);
    const pipeline = scene?.pipelines.get(kind);
    if (scene === undefined || pipeline === undefined || (this.live?.hash === hash && this.live.kind === kind)) {
      return undefined;
    }
    this.live = { hash, kind };
    this.prune();
    return { hash, kind, shared: scene.shared, pipeline };
  }

  /** Forgets everything without freeing it, for when the device is gone. */
  clear() {
    this.scenes.clear();
    this.building.clear();
    this.failures.clear();
    this.live = undefined;
  }
}
