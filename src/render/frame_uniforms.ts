import { DebugView } from "../core/document/render_enums.js";
import type { RenderSettings } from "../core/document/render_settings.js";
import type { OrbitCamera } from "./camera.js";
import type { KernelKind } from "./kernel_kind.js";
import { FRAME_BYTES } from "./kernels/bindings.js";
import { maxIterations } from "./schedule_model.js";

const DEG = Math.PI / 180;

/** The region a frame renders into. */
export interface FrameRegion {
  /** First vec4f of the region in accum. */
  base: number;
  w: number;
  h: number;
}

/**
 * The CPU copy of the Frame uniforms (kernels/bindings.ts). Settings that the kernel doesn't
 * use are packed as 0, so that changing them doesn't reset the accumulation.
 */
export class FrameUniforms {
  readonly data = new ArrayBuffer(FRAME_BYTES);
  private readonly f32 = new Float32Array(this.data);
  private readonly u32 = new Uint32Array(this.data);

  /** The words that change what's rendered: all but misc, which has the seed. */
  key(): Uint32Array<ArrayBuffer> {
    return this.u32.slice(0, FRAME_BYTES / 4 - 4);
  }

  pack(rs: RenderSettings, kind: KernelKind, cam: OrbitCamera, region: FrameRegion, seed: number, guides: boolean) {
    const f = this.f32;
    const u = this.u32;
    const path = kind === "path";
    const { eye, right, up, forward } = cam.basis();
    const tanHalf = Math.tan((cam.fov * DEG) / 2);
    const aspect = region.w > 0 && region.h > 0 ? region.w / region.h : 1;
    f.set([eye[0], eye[1], eye[2], (2 * tanHalf) / Math.max(region.h, 1)], 0);
    f.set([right[0] * tanHalf * aspect, right[1] * tanHalf * aspect, right[2] * tanHalf * aspect, 0], 4);
    f.set([up[0] * tanHalf, up[1] * tanHalf, up[2] * tanHalf, 0], 8);
    f.set([forward[0], forward[1], forward[2], 0], 12);

    // a zero sun direction or a zero sun angle would give NaN or inf
    let sd = [rs.sunDirection[0], rs.sunDirection[1], rs.sunDirection[2]];
    const sl = Math.hypot(sd[0], sd[1], sd[2]);
    sd = sl > 1e-6 ? sd.map((x) => x / sl) : [0.45, 0.8, 0.35].map((x) => x / Math.hypot(0.45, 0.8, 0.35));
    const angle = Math.max(rs.sunAngle, 0.05) * DEG;
    f.set([sd[0], sd[1], sd[2], path ? 0 : 1 / Math.tan(angle)], 16);
    const sun = rs.sunStrength;
    f.set([rs.sunColor[0] * sun, rs.sunColor[1] * sun, rs.sunColor[2] * sun, Math.sin(angle) ** 2], 20);
    const sky = rs.skyStrength;
    f.set([rs.skyColor[0] * sky, rs.skyColor[1] * sky, rs.skyColor[2] * sky, path ? 0 : rs.aoStrength], 24);
    // a path pipeline never draws a debug view, even while the preview one is still building
    u.set([region.base, region.w, region.h, path ? DebugView.NONE : rs.debugView], 28);
    // 1 - cos, in a form that keeps its precision for a small sun
    const k = 2 * Math.sin(angle / 2) ** 2;
    f.set(path ? [rs.maxBounces, rs.clampIndirect, guides ? 1 : 0, k] : [0, 0, 0, k], 32);
    u.set([path ? maxIterations(kind, rs.maxBounces) : 0, 0, 0, 0], 36);
    u.set([seed, 0, 0, 0], 40);
  }
}
