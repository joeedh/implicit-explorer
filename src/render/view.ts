import { DebugView, RenderResolution } from "../core/document/render_enums.js";
import type { RenderSettings } from "../core/document/render_settings.js";
import type { OrbitCamera } from "./camera.js";
import { Denoiser, type DenoiseState } from "./denoise.js";
import type { DenoiseKey } from "./denoise_model.js";
import { DispatchTimer, type Readback } from "./dispatch_timer.js";
import { FrameUniforms } from "./frame_uniforms.js";
import { sampleTarget, type KernelKind } from "./kernel_kind.js";
import { FRAME_BYTES, GUIDE_BYTES } from "./kernels/bindings.js";
import { DISPLAY_BYTES } from "./kernels/display.js";
import type { GpuResources } from "./resources.js";
import type { LivePipeline, SceneManager } from "./scene.js";
import {
  MIN_TILE,
  SCALES,
  SETTLED_MEASUREMENTS,
  coveredScale,
  distrustSize,
  maxIterations,
  newEstimate,
  pickScale,
  pickTileSize,
  pickTiles,
  recordMeasurement,
  tilesForBudget,
  worstTileMs,
  type CostEstimate,
  type DispatchLimits,
} from "./schedule_model.js";
import { makeStage, type Stage } from "./stage.js";
import { Warmup } from "./warmup.js";

/** What a view needs from the editor that shows it. */
export interface ViewHost {
  readonly canvas: HTMLCanvasElement;
  readonly camera: OrbitCamera;
}

/** The share of a frame's GPU time that a view may use. */
export interface ViewBudget {
  /** GPU ms its trace should take. */
  ms: number;
  /** GPU ms its trace may take in the worst case. */
  worstMs: number;
  /** Set if no view that renders has changed for a while: GPU ms its trace may take if that's efficient. */
  restMs?: number;
}

/** Display-encoded background, shown where nothing has rendered yet. */
const BACKGROUND = [0.075, 0.08, 0.095];
/** Nothing changing for this long moves a view from the low stage to the full one. */
const SETTLE_MS = 150;
/** The low stage may take this long if it hasn't covered the canvas yet. */
const COVER_MS = 1000;
/** Changes closer together than this count as one interaction, for the scale hysteresis. */
const INTERACTION_MS = 300;

/** A dispatch waiting for its measurement. */
interface Pending {
  slot: Readback | undefined;
  pixels: number;
  warmup: boolean;
  /** The estimate it belongs to, or undefined if it's not to be trusted. */
  est: CostEstimate | undefined;
}

/**
 * One render editor's share of the renderer: its accumulation buffer, its uniforms, the
 * low and full accumulation stages, the denoiser and its cost estimate. The Renderer drives
 * it once per frame (update, then encode). Design: docs/plans/0003 (Accumulation,
 * Scheduling) and 0005 (Renderer changes).
 */
export class RenderView {
  width = 0;
  height = 0;
  scale = 8;
  /** Canvas pixels per traced pixel along each axis: 1, or 2 at half resolution. */
  pixelScale = 1;
  stage: "low" | "full" = "low";
  /** Bumps on every reset; tiles rendered under an older seed are stale. */
  seed = 0;
  lastChange = 0;
  needsDisplay = true;
  lastFrameMs = 0;
  /** Samples per pixel the full stage stops at. */
  target = 32;
  private lowTarget = 32;
  /**
   * The live pipeline's kernel. The uniforms, the target and the display follow it, not the
   * settings. With "path", the low stage renders with the preview kernel once that's warmed up.
   */
  kind: KernelKind = "preview";

  private res: GpuResources | undefined;
  private context: GPUCanvasContext | undefined;
  private accum: GPUBuffer | undefined;
  /** Only with the path kernel. */
  private guides: GPUBuffer | undefined;
  private denoiser: Denoiser | undefined;
  private epochs: GPUBuffer | undefined;
  private tilesBuf: GPUBuffer | undefined;
  private frameBuf: GPUBuffer | undefined;
  private displayBuf: GPUBuffer | undefined;
  private timer: DispatchTimer | undefined;
  private viewGroup: GPUBindGroup | undefined;
  private displayGroup: GPUBindGroup | undefined;
  /** The denoised image that displayGroup binds. */
  private shownResult: GPUBuffer | undefined;
  private full: Stage = makeStage(0, 0, 0, 0, MIN_TILE, "preview");
  private low: Stage = makeStage(0, 0, 0, 0, MIN_TILE, "preview");
  private lowEpochBase = 0;
  private tileData = new Uint32Array(0);
  private frame = new FrameUniforms();
  private sceneKey = new Uint32Array(0);
  private displayKey = "";
  private seenVersion = -1;
  private seenSerial = -1;
  private seenHash = "";
  private readonly warmup = new Warmup();
  private settled = false;
  /** This frame measures the preview kernel and renders nothing else. */
  private warmFrame = false;
  /** What the low stage started with, for changes that the full one's uniforms don't show. */
  private lowKey: Uint32Array | undefined;
  /** Per kernel of the live scene. */
  private ests: Record<KernelKind, CostEstimate> = { preview: newEstimate(), path: newEstimate() };
  /** Whether a kernel has run yet; its first dispatch isn't measured. */
  private warm: Record<KernelKind, boolean> = { preview: false, path: false };
  private maxBounces = 1;
  /** Whether the live scene has subsurface scattering, which lengthens a path's worst case. */
  private sss = false;
  /** Set once the tile size has been chosen from measurements of this pipeline. */
  private tileSettled = false;
  private pending: Pending | undefined;

  constructor(
    readonly host: ViewHost,
    /** Wakes the frame loop. */
    private readonly wake: () => void = () => {}
  ) {}

  attach(res: GpuResources) {
    this.res = res;
    const device = res.device;
    const ctx = this.host.canvas.getContext("webgpu");
    if (ctx === null) {
      throw new Error("canvas.getContext('webgpu') returned null");
    }
    ctx.configure({ device, format: res.format, alphaMode: "opaque" });
    this.context = ctx;
    const U = GPUBufferUsage;
    this.frameBuf = device.createBuffer({ label: "frame", size: FRAME_BYTES, usage: U.UNIFORM | U.COPY_DST });
    this.displayBuf = device.createBuffer({ label: "display", size: DISPLAY_BYTES, usage: U.UNIFORM | U.COPY_DST });
    this.timer = new DispatchTimer(res);
    this.width = 0;
    this.height = 0;
    this.seenSerial = -1;
    this.seenHash = "";
    this.pending = undefined;
  }

  /** Drops every GPU object; after a device loss, or when the editor goes away. */
  detach(destroy: boolean) {
    this.denoiser?.release();
    if (destroy) {
      for (const b of [this.accum, this.guides, this.epochs, this.tilesBuf, this.frameBuf, this.displayBuf]) {
        b?.destroy();
      }
      this.timer?.destroy();
      this.context?.unconfigure();
    }
    this.res = undefined;
    this.context = undefined;
    this.denoiser = undefined;
    this.accum = this.guides = this.epochs = this.tilesBuf = undefined;
    this.frameBuf = this.displayBuf = undefined;
    this.timer = undefined;
    this.viewGroup = this.displayGroup = undefined;
    this.shownResult = undefined;
    this.pending = undefined;
  }

  get attached(): boolean {
    return this.res !== undefined;
  }

  private allocate() {
    const device = this.res!.device;
    const { width: w, height: h } = this;
    this.accum?.destroy();
    this.epochs?.destroy();
    this.tilesBuf?.destroy();
    // a path traced view has a low stage even at scale 1, since that renders the preview
    const least = this.kind === "path" ? 1 : 2;
    const lw = Math.ceil(w / least);
    const lh = Math.ceil(h / least);
    const fullTiles = Math.ceil(w / MIN_TILE) * Math.ceil(h / MIN_TILE);
    const lowTiles = Math.ceil(lw / MIN_TILE) * Math.ceil(lh / MIN_TILE);
    this.lowEpochBase = fullTiles;
    // the warm-up region lies behind a path traced low stage, which is at scale 2 or more
    const hw = Math.ceil(w / 2);
    const hh = Math.ceil(h / 2);
    const halfTiles = Math.ceil(hw / MIN_TILE) * Math.ceil(hh / MIN_TILE);
    this.warmup.base = w * h + hw * hh;
    this.warmup.epochBase = fullTiles + halfTiles;
    const lowPixels = this.kind === "path" ? Math.max(lw * lh, 2 * hw * hh) : lw * lh;
    const lowSlots = this.kind === "path" ? Math.max(lowTiles, 2 * halfTiles) : lowTiles;
    const U = GPUBufferUsage;
    // COPY_SRC lets readPixel inspect them for debugging
    this.accum = device.createBuffer({ label: "accum", size: (w * h + lowPixels) * 16, usage: U.STORAGE | U.COPY_SRC });
    this.epochs = device.createBuffer({ label: "tile epochs", size: (fullTiles + lowSlots) * 4, usage: U.STORAGE | U.COPY_SRC });
    this.tilesBuf = device.createBuffer({ label: "tiles", size: fullTiles * 16, usage: U.STORAGE | U.COPY_DST });
    this.tileData = new Uint32Array(fullTiles * 4);
    this.bind();
  }

  /** Makes or frees what only the path kernel needs, and makes the bind groups. */
  private bind() {
    const res = this.res!;
    const { width: w, height: h } = this;
    this.denoiser?.release();
    this.denoiser = undefined;
    this.guides?.destroy();
    this.guides = undefined;
    if (this.accum === undefined) {
      return;
    }
    if (this.kind === "path") {
      const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC;
      this.guides = res.device.createBuffer({ label: "guides", size: w * h * GUIDE_BYTES, usage });
      this.denoiser = new Denoiser(res, { w, h, accum: this.accum, guides: this.guides }, this.wake);
    }
    const buffers = [this.frameBuf!, this.accum, this.tilesBuf!, this.timer!.stats, this.epochs!, this.guides ?? res.unused, res.energy, res.blue];
    this.viewGroup = res.device.createBindGroup({
      layout: res.viewLayout,
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    this.bindDisplay(undefined);
  }

  private bindDisplay(result: GPUBuffer | undefined) {
    const res = this.res!;
    this.shownResult = result;
    const buffers = [this.displayBuf!, this.accum!, this.epochs!, result ?? res.unused];
    this.displayGroup = res.device.createBindGroup({
      layout: res.displayLayout,
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
  }

  /**
   * For debugging over CDP: a full-region pixel's accumulated value (radiance sum and
   * sample count), its tile's epoch, and the current seed.
   */
  async readPixel(x: number, y: number): Promise<{ accum: number[]; epoch: number; seed: number; round: number }> {
    const device = this.res!.device;
    const read = device.createBuffer({ size: 32, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const tile = Math.floor(y / this.full.tile) * this.full.tw + Math.floor(x / this.full.tile);
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(this.accum!, (y * this.width + x) * 16, read, 0, 16);
    enc.copyBufferToBuffer(this.epochs!, tile * 4, read, 16, 4);
    device.queue.submit([enc.finish()]);
    await read.mapAsync(GPUMapMode.READ);
    const data = read.getMappedRange();
    const out = { accum: Array.from(new Float32Array(data, 0, 4)), epoch: new Uint32Array(data, 16, 1)[0], seed: this.seed, round: this.full.rounds[tile] };
    read.unmap();
    read.destroy();
    return out;
  }

  /** Starts accumulating over: a new seed makes every tile stale, so nothing is cleared. */
  reset(now: number, budget: ViewBudget, continuous: boolean) {
    const interacting = continuous && now - this.lastChange < INTERACTION_MS;
    this.lastChange = now;
    const lowKind = this.warmup.done ? "preview" : this.kind;
    const est = this.ests[lowKind];
    const lowLimits = this.limits(lowKind, this.pickTile(lowKind, budget), budget);
    this.scale = pickScale(est, this.width, this.height, budget.ms, interacting ? this.scale : undefined);
    if (lowKind !== this.kind) {
      this.scale = coveredScale(est, this.width, this.height, this.scale, lowLimits) ?? SCALES[SCALES.length - 1];
      // nothing measures the full stage's kernel until the view has stopped somewhere else
      distrustSize(this.ests[this.kind]);
    }
    this.lowKey = undefined;
    this.ests[this.kind].size.changed();
    this.full = makeStage(this.width, this.height, 0, 0, this.pickTile(this.kind, budget), this.kind);
    const useLow = this.scale > 1 || lowKind !== this.kind;
    const lw = useLow ? Math.ceil(this.width / this.scale) : 0;
    const lh = useLow ? Math.ceil(this.height / this.scale) : 0;
    this.low = makeStage(lw, lh, this.width * this.height, this.lowEpochBase, lowLimits.tile, lowKind);
    this.stage = useLow ? "low" : "full";
    this.seed = (this.seed + 1) >>> 0 || 1;
    this.needsDisplay = true;
  }

  private pickTile(kind: KernelKind, budget: ViewBudget): number {
    return pickTileSize(this.ests[kind], maxIterations(kind, this.maxBounces, this.sss), budget.worstMs);
  }

  private limits(kind: KernelKind, tile: number, budget: ViewBudget): DispatchLimits {
    return { tile, maxIters: maxIterations(kind, this.maxBounces, this.sss), worstMs: budget.worstMs };
  }

  /** Per-frame bookkeeping: resizes, scene and setting changes, the stage switch and the denoiser. */
  update(now: number, rs: RenderSettings, scene: SceneManager, budget: ViewBudget) {
    if (this.res === undefined) {
      return;
    }
    const live = scene.live;
    const kindChanged = live !== undefined && live.kind !== this.kind;
    this.kind = live?.kind ?? this.kind;
    this.maxBounces = rs.maxBounces;
    this.sss = live?.sss ?? this.sss;
    this.pixelScale = rs.resolution === RenderResolution.HALF ? 2 : 1;
    const w = Math.ceil(this.host.canvas.width / this.pixelScale);
    const h = Math.ceil(this.host.canvas.height / this.pixelScale);
    if (w !== this.width || h !== this.height) {
      this.width = w;
      this.height = h;
      this.ests.preview.measurements = this.ests.path.measurements = 0;
      this.tileSettled = false;
      if (w > 0 && h > 0) {
        this.allocate();
      }
      this.reset(now, budget, false);
    } else if (kindChanged && w > 0 && h > 0) {
      this.allocate();
    }

    if (live !== undefined && live.serial !== this.seenSerial) {
      this.seenSerial = live.serial;
      if (live.hash !== this.seenHash) {
        this.seenHash = live.hash;
        this.ests = { preview: newEstimate(), path: newEstimate() };
        this.warm = { preview: false, path: false };
      }
      distrustSize(this.ests.preview);
      distrustSize(this.ests.path);
      this.tileSettled = false;
      this.warmup.restart();
      this.checkWarmup(live, budget);
      this.reset(now, budget, false);
      this.seenVersion = scene.version;
    } else {
      this.checkWarmup(live, budget);
    }
    // a warm-up frame leaves the picture alone, so it doesn't look for changes either
    this.warmFrame = this.warmup.due(this.converged);
    if (!this.warmFrame) {
      this.checkChanges(now, rs, scene, budget);
    }
    const dkey = `${rs.exposure}|${rs.tonemap}|${rs.debugView}|${rs.denoise}|${this.kind}|${this.pixelScale}`;
    if (dkey !== this.displayKey) {
      this.displayKey = dkey;
      this.needsDisplay = true;
    }
    this.target = sampleTarget(rs, this.kind);
    this.lowTarget = sampleTarget(rs, this.low.kind);

    const still = now - this.lastChange;
    this.settled = still > SETTLE_MS;
    if (this.stage === "low" && still > (this.low.rounds.includes(0) ? COVER_MS : SETTLE_MS)) {
      this.stage = "full";
    }
    const image = rs.denoise && this.converged && this.width > 0 && this.height > 0;
    this.denoiser?.want(image ? this.denoiseKey(rs) : undefined);
  }

  /** Starts over if anything that the view shows changed. */
  private checkChanges(now: number, rs: RenderSettings, scene: SceneManager, budget: ViewBudget) {
    if (scene.version !== this.seenVersion) {
      this.seenVersion = scene.version;
      this.reset(now, budget, true);
    }
    const differs = (a: Uint32Array, b: Uint32Array) => a.length !== b.length || a.some((v, i) => v !== b[i]);
    this.packFrame(rs, this.full);
    // everything but the seed: camera, lighting, the full region's size and the debug view
    const key = this.frame.key();
    if (differs(key, this.sceneKey)) {
      this.sceneKey = key;
      this.reset(now, budget, true);
    } else if (this.stage === "low" && this.lowKey !== undefined) {
      this.packFrame(rs, this.low);
      if (differs(this.frame.key(), this.lowKey)) {
        this.reset(now, budget, true);
      }
    }
    const est = this.ests[this.kind];
    const tile = this.pickTile(this.kind, budget);
    // a cost that rose since needs smaller tiles, but not a flicker between two sizes
    const worst = worstTileMs(est, this.full.tile, maxIterations(this.kind, this.maxBounces, this.sss)) ?? 0;
    const tooSlow = worst > 1.5 * budget.worstMs && tile < this.full.tile;
    if (est.measurements >= SETTLED_MEASUREMENTS && (!this.tileSettled || tooSlow)) {
      this.tileSettled = true;
      if (tile !== this.full.tile) {
        this.reset(now, budget, false);
      }
    }
  }

  /** Looks whether the preview kernel has been measured well enough for the low stage. */
  private checkWarmup(live: LivePipeline | undefined, budget: ViewBudget) {
    const on = this.kind === "path" && live?.preview !== undefined && this.width > 0 && this.height > 0;
    const limits = this.limits("preview", this.pickTile("preview", budget), budget);
    this.warmup.check(on, this.ests.preview, this.width, this.height, budget.ms, limits);
  }

  /** Whether the preview kernel still has to be measured. */
  get warming(): boolean {
    return this.warmup.needed;
  }

  /** What the samples so far, at this exposure, would be denoised as. */
  private denoiseKey(rs: RenderSettings): DenoiseKey {
    return { seed: this.seed, rounds: this.full.rounds.reduce((a, b) => a + b, 0), exposure: rs.exposure };
  }

  /** Whether the denoiser has a dispatch to record, or is starting up. */
  get denoising(): boolean {
    return this.denoiser?.busy ?? false;
  }

  get denoiseState(): DenoiseState {
    return this.denoiser?.state ?? "off";
  }

  private current(): Stage {
    return this.stage === "low" ? this.low : this.full;
  }

  private currentTarget(): number {
    return this.stage === "low" ? this.lowTarget : this.target;
  }

  private availableTiles(): number {
    const target = this.currentTarget();
    let n = 0;
    for (const r of this.current().rounds) {
      if (r < target) {
        n++;
      }
    }
    return n;
  }

  /** Whether there's something to trace this frame. */
  hasWork(): boolean {
    return this.res !== undefined && this.width > 0 && (this.warmFrame || this.availableTiles() > 0);
  }

  /** True when there's nothing left to render; a hidden (zero-size) view counts. */
  get converged(): boolean {
    return this.width === 0 || this.height === 0 || (this.stage === "full" && (this.res === undefined || this.availableTiles() === 0));
  }

  /** Samples per pixel reached in the full stage (the fewest of any tile). */
  get samples(): number {
    let min = Infinity;
    for (const r of this.full.rounds) {
      min = Math.min(min, r);
    }
    return this.stage === "full" && Number.isFinite(min) ? min : 0;
  }

  /** Whether nothing has changed for a while. */
  get atRest(): boolean {
    return this.settled && !this.warmFrame;
  }

  /** The low stage's kernel. */
  get lowKind(): KernelKind {
    return this.low.kind;
  }

  /** The cost of what's rendering now. */
  get est(): CostEstimate {
    return this.ests[this.current().kind];
  }

  /** Pixels per tile edge, which depends on how long the scene could take. */
  get tile(): number {
    return this.full.tile;
  }

  /** Fills the frame uniforms for a stage. Only the full one has guides. */
  private packFrame(rs: RenderSettings, st: Stage, seed = this.seed) {
    // a path traced view never shows a debug view, even while its pipeline is still building
    const debug = this.kind === "path" ? DebugView.NONE : rs.debugView;
    this.frame.pack(rs, st.kind, this.host.camera, st, seed, st === this.full, debug, this.sss);
  }

  /** Records this frame's trace (if live is given), denoiser step and display into enc. */
  encode(enc: GPUCommandEncoder, rs: RenderSettings, live: LivePipeline | undefined, budget: ViewBudget, denoise: boolean) {
    if (this.res === undefined || this.width === 0 || this.viewGroup === undefined) {
      // nothing to show on a hidden canvas
      this.needsDisplay = false;
      return;
    }
    if (live !== undefined && this.hasWork()) {
      this.encodeTrace(enc, rs, live, budget);
    }
    if (denoise && this.denoiser?.encode(enc)) {
      this.needsDisplay = true;
    }
    if (this.needsDisplay) {
      this.encodeDisplay(enc, rs);
    }
  }

  private encodeTrace(enc: GPUCommandEncoder, rs: RenderSettings, live: LivePipeline, budget: ViewBudget) {
    const res = this.res!;
    const warm = this.warmFrame;
    const st = warm ? this.warmup.stage(this.width, this.height, this.pickTile("preview", budget)) : this.current();
    const { tile } = st;
    const est = this.ests[st.kind];
    const available = warm ? st.rounds.length : this.availableTiles();
    const n = tilesForBudget(est, budget.ms, available, this.limits(st.kind, tile, budget), budget.restMs);
    let picked = 0;
    let pixels = 0;
    const pick = pickTiles(st.rounds, st.cursor, n, warm ? 1 : this.currentTarget());
    st.cursor = pick.cursor;
    for (const t of pick.tiles) {
      const tx = (t % st.tw) * tile;
      const ty = Math.floor(t / st.tw) * tile;
      this.tileData.set([tx, ty, st.rounds[t], st.epochBase + t], picked * 4);
      pixels += Math.min(tile, st.w - tx) * Math.min(tile, st.h - ty);
      st.rounds[t]++;
      picked++;
    }
    if (picked === 0) {
      return;
    }

    const q = res.device.queue;
    // no view has seed 0, so nothing of a warm-up is ever shown
    this.packFrame(rs, st, warm ? 0 : this.seed);
    if (st === this.low && st.kind !== this.kind) {
      this.lowKey ??= this.frame.key();
    }
    q.writeBuffer(this.frameBuf!, 0, this.frame.data);
    q.writeBuffer(this.tilesBuf!, 0, this.tileData, 0, picked * 4);
    enc.clearBuffer(this.timer!.stats);

    const pass = enc.beginComputePass(this.timer!.passDescriptor);
    pass.setPipeline(st.kind === live.kind ? live.pipeline : live.preview!);
    pass.setBindGroup(0, live.paramsGroup);
    pass.setBindGroup(1, this.viewGroup!);
    pass.dispatchWorkgroups(tile / 8, tile / 8, picked);
    pass.end();

    const slot = this.timer!.record(enc);
    this.pending = { slot, pixels, warmup: warm, est: this.warm[st.kind] ? est : undefined };
    this.warm[st.kind] = true;
    this.warmFrame = false;
    if (warm) {
      this.warmup.sent(slot !== undefined);
    } else {
      this.needsDisplay = true;
    }
  }

  private encodeDisplay(enc: GPUCommandEncoder, rs: RenderSettings) {
    const res = this.res!;
    const result = rs.denoise && this.converged ? this.denoiser?.resultFor(this.denoiseKey(rs)) : undefined;
    if (result !== this.shownResult) {
      this.bindDisplay(result);
    }
    const d = new ArrayBuffer(DISPLAY_BYTES);
    const u = new Uint32Array(d);
    const f = new Float32Array(d);
    u.set([this.full.base, this.full.w, this.full.h, this.kind === "path" ? DebugView.NONE : rs.debugView], 0);
    u.set([this.low.base, this.low.w, this.low.h, this.scale], 4);
    u.set([this.full.tw, Math.max(this.low.tw, 1), this.lowEpochBase, this.seed], 8);
    f.set([Math.pow(2, rs.exposure), this.pixelScale, 0, 0], 12);
    u.set([rs.tonemap, this.full.tile, result !== undefined ? 1 : 0, this.low.tile], 16);
    f.set([BACKGROUND[0], BACKGROUND[1], BACKGROUND[2], 1], 20);
    res.device.queue.writeBuffer(this.displayBuf!, 0, d);

    const pass = enc.beginRenderPass({
      colorAttachments: [
        {
          view: this.context!.getCurrentTexture().createView(),
          clearValue: { r: BACKGROUND[0], g: BACKGROUND[1], b: BACKGROUND[2], a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(res.displayPipeline);
    pass.setBindGroup(0, this.displayGroup!);
    pass.draw(3);
    pass.end();
    this.needsDisplay = false;
  }

  /** After the submit: folds the dispatch's time into its estimate when it's known. */
  async afterSubmit(done: Promise<number>) {
    const p = this.pending;
    this.pending = undefined;
    if (p?.slot === undefined) {
      return;
    }
    const time = await this.timer?.read(p.slot, done);
    if (time === undefined) {
      return;
    }
    this.lastFrameMs = time.ms;
    if (p.est !== undefined) {
      recordMeasurement(p.est, time.ms, p.pixels, time.iterations);
    }
    if (p.warmup) {
      this.warmup.measured();
    }
  }
}
