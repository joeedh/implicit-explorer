import type { RenderSettings } from "../core/document/render_settings.js";
import type { OrbitCamera } from "./camera.js";
import { FRAME_BYTES } from "./kernels/bindings.js";
import { DISPLAY_BYTES } from "./kernels/display.js";
import type { GpuResources } from "./resources.js";
import type { LivePipeline, SceneManager } from "./scene.js";
import { TILE, newEstimate, pickScale, pickTiles, recordMeasurement, tilesForBudget, type CostEstimate } from "./schedule_model.js";

/** What a view needs from the editor that shows it. */
export interface ViewHost {
  readonly canvas: HTMLCanvasElement;
  readonly camera: OrbitCamera;
}

/** Display-encoded background, shown where nothing has rendered yet. */
const BACKGROUND = [0.075, 0.08, 0.095];
/** Nothing changing for this long moves a view from the low stage to the full one. */
const SETTLE_MS = 150;
/** Changes closer together than this count as one interaction, for the scale hysteresis. */
const INTERACTION_MS = 300;
const DEG = Math.PI / 180;

/** One accumulation region and its tiles. */
interface Stage {
  w: number;
  h: number;
  /** First vec4f of the region in accum. */
  base: number;
  /** First epoch slot of its tiles. */
  epochBase: number;
  tw: number;
  th: number;
  rounds: Uint32Array;
  cursor: number;
}

function makeStage(w: number, h: number, base: number, epochBase: number): Stage {
  const tw = Math.ceil(w / TILE);
  const th = Math.ceil(h / TILE);
  return { w, h, base, epochBase, tw, th, rounds: new Uint32Array(tw * th), cursor: 0 };
}

interface Readback {
  buffer: GPUBuffer;
  busy: boolean;
}

/** A dispatch waiting for its measurement. */
interface Pending {
  slot: Readback | undefined;
  pixels: number;
  tiles: number;
  serial: number;
  discard: boolean;
}

/**
 * One render editor's share of the renderer: its accumulation buffer, its uniforms, the
 * low and full accumulation stages, and its cost estimate. The Renderer drives it once per
 * frame (update, then encode). Design: docs/plans/0003 (Accumulation, Scheduling).
 */
export class RenderView {
  width = 0;
  height = 0;
  scale = 8;
  stage: "low" | "full" = "low";
  /** Bumps on every reset; tiles rendered under an older seed are stale. */
  seed = 0;
  lastChange = 0;
  est: CostEstimate = newEstimate();
  needsDisplay = true;
  lastFrameMs = 0;
  /** Samples per pixel the full stage stops at. */
  target = 32;

  private res: GpuResources | undefined;
  private context: GPUCanvasContext | undefined;
  private accum: GPUBuffer | undefined;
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
  private full: Stage = makeStage(0, 0, 0, 0);
  private low: Stage = makeStage(0, 0, 0, 0);
  private lowEpochBase = 0;
  private tileData = new Uint32Array(0);
  private frameF32 = new Float32Array(FRAME_BYTES / 4);
  private frameU32 = new Uint32Array(this.frameF32.buffer);
  private sceneKey = new Uint32Array(0);
  private displayKey = "";
  private seenVersion = -1;
  private seenSerial = -1;
  private discardNext = false;
  private pending: Pending | undefined;

  constructor(readonly host: ViewHost) {}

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
    this.pending = undefined;
  }

  /** Drops every GPU object; after a device loss, or when the editor goes away. */
  detach(destroy: boolean) {
    if (destroy) {
      for (const b of [this.accum, this.epochs, this.tilesBuf, this.frameBuf, this.displayBuf, this.stats, this.resolve]) {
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
    this.accum = this.epochs = this.tilesBuf = this.frameBuf = this.displayBuf = this.stats = this.resolve = undefined;
    this.querySet = undefined;
    this.readbacks = [];
    this.viewGroup = this.displayGroup = undefined;
    this.pending = undefined;
  }

  get attached(): boolean {
    return this.res !== undefined;
  }

  private allocate() {
    const res = this.res!;
    const device = res.device;
    const { width: w, height: h } = this;
    this.accum?.destroy();
    this.epochs?.destroy();
    this.tilesBuf?.destroy();
    // the low region is largest at scale 2
    const lw = Math.ceil(w / 2);
    const lh = Math.ceil(h / 2);
    const fullTiles = Math.ceil(w / TILE) * Math.ceil(h / TILE);
    const lowTiles = Math.ceil(lw / TILE) * Math.ceil(lh / TILE);
    this.lowEpochBase = fullTiles;
    const U = GPUBufferUsage;
    // COPY_SRC lets readPixel inspect them for debugging
    this.accum = device.createBuffer({ label: "accum", size: (w * h + lw * lh) * 16, usage: U.STORAGE | U.COPY_SRC });
    this.epochs = device.createBuffer({ label: "tile epochs", size: (fullTiles + lowTiles) * 4, usage: U.STORAGE | U.COPY_SRC });
    this.tilesBuf = device.createBuffer({ label: "tiles", size: fullTiles * 16, usage: U.STORAGE | U.COPY_DST });
    this.tileData = new Uint32Array(fullTiles * 4);
    this.viewGroup = device.createBindGroup({
      layout: res.viewLayout,
      entries: [
        { binding: 0, resource: { buffer: this.frameBuf! } },
        { binding: 1, resource: { buffer: this.accum } },
        { binding: 2, resource: { buffer: this.tilesBuf } },
        { binding: 3, resource: { buffer: this.stats! } },
        { binding: 4, resource: { buffer: this.epochs } },
      ],
    });
    this.displayGroup = device.createBindGroup({
      layout: res.displayLayout,
      entries: [
        { binding: 0, resource: { buffer: this.displayBuf! } },
        { binding: 1, resource: { buffer: this.accum } },
        { binding: 2, resource: { buffer: this.epochs } },
      ],
    });
  }

  /**
   * For debugging over CDP: a full-region pixel's accumulated value (radiance sum and
   * sample count), its tile's epoch, and the current seed.
   */
  async readPixel(x: number, y: number): Promise<{ accum: number[]; epoch: number; seed: number; round: number }> {
    const device = this.res!.device;
    const read = device.createBuffer({ size: 32, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const tile = Math.floor(y / TILE) * this.full.tw + Math.floor(x / TILE);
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
  reset(now: number, budget: number, continuous: boolean) {
    const interacting = continuous && now - this.lastChange < INTERACTION_MS;
    this.lastChange = now;
    this.scale = pickScale(this.est, this.width, this.height, budget, interacting ? this.scale : undefined);
    this.full = makeStage(this.width, this.height, 0, 0);
    this.low =
      this.scale > 1
        ? makeStage(Math.ceil(this.width / this.scale), Math.ceil(this.height / this.scale), this.width * this.height, this.lowEpochBase)
        : makeStage(0, 0, 0, this.lowEpochBase);
    this.stage = this.scale > 1 ? "low" : "full";
    this.seed = (this.seed + 1) >>> 0 || 1;
    this.needsDisplay = true;
  }

  /** Per-frame bookkeeping: resizes, scene and setting changes, and the stage switch. */
  update(now: number, rs: RenderSettings, scene: SceneManager, budget: number) {
    if (this.res === undefined) {
      return;
    }
    const w = this.host.canvas.width;
    const h = this.host.canvas.height;
    if (w !== this.width || h !== this.height) {
      this.width = w;
      this.height = h;
      if (w > 0 && h > 0) {
        this.allocate();
      }
      this.reset(now, budget, false);
    }

    const live = scene.live;
    if (live !== undefined && live.serial !== this.seenSerial) {
      this.seenSerial = live.serial;
      this.est = newEstimate();
      this.discardNext = true;
      this.reset(now, budget, false);
    } else if (scene.version !== this.seenVersion) {
      this.reset(now, budget, true);
    }
    this.seenVersion = scene.version;

    this.packFrame(rs, this.full);
    // everything but the seed: camera, lighting, the full region's size and the debug view
    const key = this.frameU32.slice(0, 8 * 4);
    if (key.length !== this.sceneKey.length || key.some((v, i) => v !== this.sceneKey[i])) {
      this.sceneKey = key;
      this.reset(now, budget, true);
    }
    const dkey = `${rs.exposure}|${rs.tonemap}|${rs.debugView}`;
    if (dkey !== this.displayKey) {
      this.displayKey = dkey;
      this.needsDisplay = true;
    }
    this.target = Math.max(1, rs.previewSamples);

    if (this.stage === "low" && now - this.lastChange > SETTLE_MS) {
      this.stage = "full";
    }
  }

  private current(): Stage {
    return this.stage === "low" ? this.low : this.full;
  }

  private availableTiles(): number {
    let n = 0;
    for (const r of this.current().rounds) {
      if (r < this.target) {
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

  /** Fills the frame uniforms for a stage, from the camera and the render settings. */
  private packFrame(rs: RenderSettings, st: Stage) {
    const f = this.frameF32;
    const u = this.frameU32;
    const cam = this.host.camera;
    const { eye, right, up, forward } = cam.basis();
    const tanHalf = Math.tan((cam.fov * DEG) / 2);
    const aspect = st.w > 0 && st.h > 0 ? st.w / st.h : 1;
    f.set([eye[0], eye[1], eye[2], (2 * tanHalf) / Math.max(st.h, 1)], 0);
    f.set([right[0] * tanHalf * aspect, right[1] * tanHalf * aspect, right[2] * tanHalf * aspect, 0], 4);
    f.set([up[0] * tanHalf, up[1] * tanHalf, up[2] * tanHalf, 0], 8);
    f.set([forward[0], forward[1], forward[2], 0], 12);

    // guards from the pressure test: a zero sun direction or a zero sun angle would give NaN or inf
    let sd = [rs.sunDirection[0], rs.sunDirection[1], rs.sunDirection[2]];
    const sl = Math.hypot(sd[0], sd[1], sd[2]);
    sd = sl > 1e-6 ? sd.map((x) => x / sl) : [0.45, 0.8, 0.35].map((x) => x / Math.hypot(0.45, 0.8, 0.35));
    const angle = Math.max(rs.sunAngle, 0.05) * DEG;
    f.set([sd[0], sd[1], sd[2], 1 / Math.tan(angle)], 16);
    const sun = rs.sunStrength;
    f.set([rs.sunColor[0] * sun, rs.sunColor[1] * sun, rs.sunColor[2] * sun, Math.cos(angle)], 20);
    const sky = rs.skyStrength;
    f.set([rs.skyColor[0] * sky, rs.skyColor[1] * sky, rs.skyColor[2] * sky, rs.aoStrength], 24);
    u.set([st.base, st.w, st.h, rs.debugView], 28);
    u.set([this.seed, 0, 0, 0], 32);
  }

  /** Records this frame's trace (if the budget allows one) and display into enc. */
  encode(enc: GPUCommandEncoder, rs: RenderSettings, live: LivePipeline | undefined, budget: number) {
    const res = this.res;
    if (res === undefined || this.width === 0 || this.viewGroup === undefined) {
      // nothing to show on a hidden canvas
      this.needsDisplay = false;
      return;
    }
    if (live !== undefined && this.hasWork()) {
      this.encodeTrace(enc, rs, live, budget);
    }
    if (this.needsDisplay) {
      this.encodeDisplay(enc, rs);
    }
  }

  private encodeTrace(enc: GPUCommandEncoder, rs: RenderSettings, live: LivePipeline, budget: number) {
    const res = this.res!;
    const st = this.current();
    const n = tilesForBudget(this.est, budget, this.availableTiles());
    let picked = 0;
    let pixels = 0;
    const pick = pickTiles(st.rounds, st.cursor, n, this.target);
    st.cursor = pick.cursor;
    for (const t of pick.tiles) {
      const tx = (t % st.tw) * TILE;
      const ty = Math.floor(t / st.tw) * TILE;
      this.tileData.set([tx, ty, st.rounds[t], st.epochBase + t], picked * 4);
      pixels += Math.min(TILE, st.w - tx) * Math.min(TILE, st.h - ty);
      st.rounds[t]++;
      picked++;
    }
    if (picked === 0) {
      return;
    }

    const q = res.device.queue;
    this.packFrame(rs, st);
    q.writeBuffer(this.frameBuf!, 0, this.frameF32);
    q.writeBuffer(this.tilesBuf!, 0, this.tileData, 0, picked * 4);
    enc.clearBuffer(this.stats!);

    const pass = enc.beginComputePass(
      this.querySet !== undefined ? { timestampWrites: { querySet: this.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {}
    );
    pass.setPipeline(live.pipeline);
    pass.setBindGroup(0, live.paramsGroup);
    pass.setBindGroup(1, this.viewGroup!);
    pass.dispatchWorkgroups(TILE / 8, TILE / 8, picked);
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
    this.pending = { slot, pixels, tiles: picked, serial: live.serial, discard: this.discardNext };
    this.discardNext = false;
    this.needsDisplay = true;
  }

  private encodeDisplay(enc: GPUCommandEncoder, rs: RenderSettings) {
    const res = this.res!;
    const d = new ArrayBuffer(DISPLAY_BYTES);
    const u = new Uint32Array(d);
    const f = new Float32Array(d);
    const lowActive = this.low.w > 0 ? this.scale : 1;
    u.set([this.full.base, this.full.w, this.full.h, rs.debugView], 0);
    u.set([this.low.base, this.low.w, this.low.h, lowActive], 4);
    u.set([this.full.tw, Math.max(this.low.tw, 1), this.lowEpochBase, this.seed], 8);
    f.set([Math.pow(2, rs.exposure), rs.tonemap, 0, 0], 12);
    f.set([BACKGROUND[0], BACKGROUND[1], BACKGROUND[2], 1], 16);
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
        if (!p.discard && p.serial === this.seenSerial && ms >= 0) {
          recordMeasurement(this.est, ms, p.pixels, iters, p.tiles);
        }
      },
      () => {
        // the device went away; the buffer goes with it
        slot.busy = false;
      }
    );
  }
}
