import type { GpuResources } from "./resources.js";

/** A buffer that a dispatch's timestamps and iteration count are read back through. */
export interface Readback {
  buffer: GPUBuffer;
  busy: boolean;
}

/** What a dispatch took. */
export interface DispatchTime {
  ms: number;
  iterations: number;
}

/** Times a view's dispatches, with GPU timestamps where there are any. */
export class DispatchTimer {
  /** The kernel counts its iterations here. */
  readonly stats: GPUBuffer;
  private readonly querySet: GPUQuerySet | undefined;
  private readonly resolve: GPUBuffer | undefined;
  private readonly readbacks: Readback[];

  constructor(res: GpuResources) {
    const device = res.device;
    const U = GPUBufferUsage;
    this.stats = device.createBuffer({ label: "stats", size: 16, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST });
    if (res.timestamps) {
      this.querySet = device.createQuerySet({ type: "timestamp", count: 2 });
      this.resolve = device.createBuffer({ label: "timestamps", size: 16, usage: U.QUERY_RESOLVE | U.COPY_SRC });
    }
    this.readbacks = [0, 1, 2].map(() => ({
      buffer: device.createBuffer({ label: "readback", size: 32, usage: U.MAP_READ | U.COPY_DST }),
      busy: false,
    }));
  }

  destroy() {
    this.stats.destroy();
    this.resolve?.destroy();
    this.querySet?.destroy();
    for (const r of this.readbacks) {
      r.buffer.destroy();
    }
  }

  get passDescriptor(): GPUComputePassDescriptor {
    return this.querySet !== undefined
      ? { timestampWrites: { querySet: this.querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } }
      : {};
  }

  /** Records the copies after the pass; undefined when every readback is in use. */
  record(enc: GPUCommandEncoder): Readback | undefined {
    const slot = this.readbacks.find((r) => !r.busy);
    if (slot !== undefined) {
      slot.busy = true;
      if (this.querySet !== undefined) {
        enc.resolveQuerySet(this.querySet, 0, 2, this.resolve!, 0);
        enc.copyBufferToBuffer(this.resolve!, 0, slot.buffer, 0, 16);
      }
      enc.copyBufferToBuffer(this.stats, 0, slot.buffer, 16, 4);
    }
    return slot;
  }

  /**
   * After the submit: what it took, or undefined if the device went away. `done` gives the
   * submit-to-done time, used without timestamps.
   */
  async read(slot: Readback, done: Promise<number>): Promise<DispatchTime | undefined> {
    try {
      const [, wallMs] = await Promise.all([slot.buffer.mapAsync(GPUMapMode.READ), done]);
      const data = slot.buffer.getMappedRange();
      const t = new BigUint64Array(data, 0, 2);
      const iterations = new Uint32Array(data, 16, 1)[0];
      const ms = this.querySet !== undefined ? Number(t[1] - t[0]) / 1e6 : wallMs;
      slot.buffer.unmap();
      return { ms, iterations };
    } catch {
      return undefined;
    } finally {
      slot.busy = false;
    }
  }
}
