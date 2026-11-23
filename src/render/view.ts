import { DebugView } from "../core/document/render_enums.js";
import type { RenderSettings } from "../core/document/render_settings.js";
import type { OrbitCamera } from "./camera.js";
import { Denoiser, type DenoiseState } from "./denoise.js";
import type { DenoiseKey } from "./denoise_model.js";
import { FrameUniforms } from "./frame_uniforms.js";
import { sampleTarget, type KernelKind } from "./kernel_kind.js";
import { FRAME_BYTES, GUIDE_BYTES } from "./kernels/bindings.js";
import { DISPLAY_BYTES } from "./kernels/display.js";
import type { GpuResources } from "./resources.js";
import type { LivePipeline, SceneManager } from "./scene.js";
import {
  MIN_TILE,
  SETTLED_MEASUREMENTS,
  maxIterations,
  newEstimate,
  pickScale,
  pickTileSize,
  pickTiles,
  recordMeasurement,
  tilesForBudget,
  type CostEstimate,
} from "./schedule_model.js";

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
}

/** Display-encoded background, shown where nothing has rendered yet. */
const BACKGROUND = [0.075, 0.08, 0.095];
/** Nothing changing for this long moves a view from the low stage to the full one. */
const SETTLE_MS = 150;
/** Changes closer together than this count as one interaction, for the scale hysteresis. */
const INTERACTION_MS = 300;

/** One accumulation region and its tiles. */
interface Stage {
  w: number;
  h: number;
  /** First vec4f of the region in accum. */
  base: number;
  /** First epoch slot of its tiles. */
  epochBase: number;
  /** Pixels per tile edge. */
  tile: number;
  /** The kernel it renders with. */
  kind: KernelKind;
  tw: number;
  th: number;
  rounds: Uint32Array;
  cursor: number;
}

function makeStage(w: number, h: number, base: number, epochBase: number, tile: number, kind: KernelKind): Stage {
  const tw = Math.ceil(w / tile);
  const th = Math.ceil(h / tile);
  return { w, h, base, epochBase, tile, kind, tw, th, rounds: new Uint32Array(tw * th), cursor: 0 };
}

interface Readback {
  buffer: GPUBuffer;
  busy: boolean;
}

/** A dispatch waiting for its measurement. */
interface Pending {
  slot: Readback | undefined;
  pixels: number;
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
   * settings. With "path", the low stage renders with the preview kernel once that's built.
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
  private stats: GPUBuffer | undefined;
  private querySet: GPUQuerySet | undefined;
  private resolve: GPUBuffer | undefined;
  private readbacks: Readback[] = [];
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
  private hadPreview = false;
  /** Per kernel of the live scene. */
  private ests: Record<KernelKind, CostEstimate> = { preview: newEstimate(), path: newEstimate() };
  /** Whether a kernel has run yet; its first dispatch isn't measured. */
  private warm: Record<KernelKind, boolean> = { preview: false, path: false };
  private maxBounces = 1;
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
    this.stats = device.createBuffer({ label: "stats", size: 16, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST });
    if (res.timestamps) {
      this.querySet = device.createQuerySet({ type: "timestamp", count: 2 });
      this.resolve = device.createBuffer({ label: "timestamps", size: 16, usage: U.QUERY_RESOLVE | U.COPY_SRC });
    }
    this.readbacks = [0, 1, 2].map(() => ({
      buffer: device.createBuffer({ label: "readback", size: 32, usage: U.MAP_READ | U.COPY_DST }),
      busy: false,
    }));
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
      for (const b of [this.accum, this.guides, this.epochs, this.tilesBuf, this.frameBuf, this.displayBuf, this.stats, this.resolve]) {
        b?.destroy();
      }
      this.querySet?.destroy();
      for (const r of this.readbacks) {
        r.buffer.destroy();
      }
      this.context?.unconfigure();
    }
    this.res = undefined;
    this.context = undefined;
    this.denoiser = undefined;
    this.accum = this.guides = this.epochs = this.tilesBuf = undefined;
    this.frameBuf = this.displayBuf = this.stats = this.resolve = undefined;
    this.querySet = undefined;
    this.readbacks = [];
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
    const U = GPUBufferUsage;
    // COPY_SRC lets readPixel inspect them for debugging
    this.accum = device.createBuffer({ label: "accum", size: (w * h + lw * lh) * 16, usage: U.STORAGE | U.COPY_SRC });
    this.epochs = device.createBuffer({ label: "tile epochs", size: (fullTiles + lowTiles) * 4, usage: U.STORAGE | U.COPY_SRC });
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
    const buffers = [this.frameBuf!, this.accum, this.tilesBuf!, this.stats!, this.epochs!, this.guides ?? res.unused, res.energy];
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
    const lowKind = this.hadPreview ? "preview" : this.kind;
    this.scale = pickScale(this.ests[lowKind], this.width, this.height, budget.ms, interacting ? this.scale : undefined);
    this.full = makeStage(this.width, this.height, 0, 0, this.pickTile(this.kind, budget), this.kind);
    const useLow = this.scale > 1 || lowKind !== this.kind;
    const lw = useLow ? Math.ceil(this.width / this.scale) : 0;
    const lh = useLow ? Math.ceil(this.height / this.scale) : 0;
    this.low = makeStage(lw, lh, this.width * this.height, this.lowEpochBase, this.pickTile(lowKind, budget), lowKind);
    this.stage = useLow ? "low" : "full";
    this.seed = (this.seed + 1) >>> 0 || 1;
    this.needsDisplay = true;
  }

  private pickTile(kind: KernelKind, budget: ViewBudget): number {
    return pickTileSize(this.ests[kind], maxIterations(kind, this.maxBounces), budget.worstMs);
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
    const w = this.host.canvas.width;
    const h = this.host.canvas.height;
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
      this.hadPreview = live.preview !== undefined;
      if (live.hash !== this.seenHash) {
        this.seenHash = live.hash;
        this.ests = { preview: newEstimate(), path: newEstimate() };
        this.warm = { preview: false, path: false };
      }
      this.tileSettled = false;
      this.reset(now, budget, false);
    } else if (scene.version !== this.seenVersion) {
      this.reset(now, budget, true);
    }
    this.seenVersion = scene.version;
    if (live?.preview !== undefined && !this.hadPreview) {
      // renders with it once now, so that it's been measured when the view is next moved
      this.hadPreview = true;
      this.reset(now, budget, false);
    }

    this.packFrame(rs, this.full);
    // everything but the seed: camera, lighting, the full region's size and the debug view
    const key = this.frame.key();
    if (key.length !== this.sceneKey.length || key.some((v, i) => v !== this.sceneKey[i])) {
      this.sceneKey = key;
      this.reset(now, budget, true);
    }
    if (!this.tileSettled && this.ests[this.kind].measurements >= SETTLED_MEASUREMENTS) {
      this.tileSettled = true;
      if (this.pickTile(this.kind, budget) !== this.full.tile) {
        this.reset(now, budget, false);
      }
    }
    const dkey = `${rs.exposure}|${rs.tonemap}|${rs.debugView}|${rs.denoise}|${this.kind}`;
    if (dkey !== this.displayKey) {
      this.displayKey = dkey;
      this.needsDisplay = true;
    }
    this.target = sampleTarget(rs, this.kind);
    this.lowTarget = sampleTarget(rs, this.low.kind);

    if (this.stage === "low" && now - this.lastChange > SETTLE_MS) {
      this.stage = "full";
    }
    const image = rs.denoise && this.converged && this.width > 0 && this.height > 0;
    this.denoiser?.want(image ? this.denoiseKey(rs) : undefined);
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

  /** Whether there's a tile left to render in the current stage. */
  hasWork(): boolean {
    return this.res !== undefined && this.width > 0 && this.availableTiles() > 0;
  }

  /** True when there's nothing left to render; a hidden (zero-size) view counts. */
  get converged(): boolean {
    return this.width === 0 || this.height === 0 || (this.stage === "full" && !this.hasWork());
  }

  /** Samples per pixel reached in the full stage (the fewest of any tile). */
  get samples(): number {
    let min = Infinity;
    for (const r of this.full.rounds) {
      min = Math.min(min, r);
    }
    return this.stage === "full" && Number.isFinite(min) ? min : 0;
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
  private packFrame(rs: RenderSettings, st: Stage) {
    // a path traced view never shows a debug view, even while its pipeline is still building
    const debug = this.kind === "path" ? DebugView.NONE : rs.debugView;
    this.frame.pack(rs, st.kind, this.host.camera, st, this.seed, st === this.full, debug);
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
    const st = this.current();
    const { tile } = st;
    const est = this.ests[st.kind];
    const maxIters = maxIterations(st.kind, this.maxBounces);
    const n = tilesForBudget(est, budget.ms, this.availableTiles(), { tile, maxIters, worstMs: budget.worstMs });
    let picked = 0;
    let pixels = 0;
    const pick = pickTiles(st.rounds, st.cursor, n, this.currentTarget());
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
    this.packFrame(rs, st);
    q.writeBuffer(this.frameBuf!, 0, this.frame.data);
    q.writeBuffer(this.tilesBuf!, 0, this.tileData, 0, picked * 4);
    enc.clearBuffer(this.stats!);

    const pass = enc.beginComputePass(
      this.querySet !== undefined ? { timestampWrites: { querySet: this.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {}
    );
    pass.setPipeline(st.kind === live.kind ? live.pipeline : live.preview!);
    pass.setBindGroup(0, live.paramsGroup);
    pass.setBindGroup(1, this.viewGroup!);
    pass.dispatchWorkgroups(tile / 8, tile / 8, picked);
    pass.end();

    const slot = this.readbacks.find((r) => !r.busy);
    if (slot !== undefined) {
      slot.busy = true;
      if (this.querySet !== undefined) {
        enc.resolveQuerySet(this.querySet, 0, 2, this.resolve!, 0);
        enc.copyBufferToBuffer(this.resolve!, 0, slot.buffer, 0, 16);
      }
      enc.copyBufferToBuffer(this.stats!, 0, slot.buffer, 16, 4);
    }
    this.pending = { slot, pixels, est: this.warm[st.kind] ? est : undefined };
    this.warm[st.kind] = true;
    this.needsDisplay = true;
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
    f.set([Math.pow(2, rs.exposure), 0, 0, 0], 12);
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

  /**
   * After the submit: reads the dispatch's timestamps and iteration count back, and folds
   * them into the estimate. wallMs is the submit-to-done time, used without timestamps.
   */
  afterSubmit(done: Promise<number>) {
    const p = this.pending;
    this.pending = undefined;
    if (p === undefined) {
      return;
    }
    const slot = p.slot;
    if (slot === undefined) {
      return;
    }
    const timestamps = this.querySet !== undefined;
    void Promise.all([slot.buffer.mapAsync(GPUMapMode.READ), done]).then(
      ([, wallMs]) => {
        const data = slot.buffer.getMappedRange();
        const t = new BigUint64Array(data, 0, 2);
        const iters = new Uint32Array(data, 16, 1)[0];
        const ms = timestamps ? Number(t[1] - t[0]) / 1e6 : wallMs;
        slot.buffer.unmap();
        slot.busy = false;
        this.lastFrameMs = ms;
        if (p.est !== undefined && ms >= 0) {
          recordMeasurement(p.est, ms, p.pixels, iters);
        }
      },
      () => {
        // the device went away; the buffer goes with it
        slot.busy = false;
      }
    );
  }
}
