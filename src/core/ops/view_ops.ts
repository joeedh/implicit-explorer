import { ToolOp, UndoFlags } from "../../pathux.js";
import type { OrbitCamera } from "../../render/camera.js";

/** What a camera gesture drives: the editor's camera, and a way to say it changed. */
export interface CameraHost {
  camera: OrbitCamera;
  /** The canvas height in CSS pixels, for panning at cursor speed. */
  viewHeight(): number;
  cameraChanged(): void;
}

/** Degrees of orbit per CSS pixel of drag. */
const ORBIT_SPEED = 0.4;
/** Dolly factor per CSS pixel of vertical drag, as an exponent. */
const DOLLY_SPEED = 0.01;

/**
 * Base of the render editor's camera drags. Each is a modal ToolOp with NO_UNDO: the
 * camera is view state. It works from the camera as it was at the press, so Escape, a
 * right-click or a lost pointer restores it exactly. The toolstack skips its cancel
 * handling for NO_UNDO ops, so modalEnd restores the camera itself.
 */
abstract class CameraDragOp extends ToolOp<{}, {}> {
  private host: CameraHost | undefined;
  private start: OrbitCamera | undefined;
  private x0 = 0;
  private y0 = 0;

  constructor(host?: CameraHost, e?: PointerEvent) {
    super();
    this.host = host;
    this.start = host?.camera.copy();
    this.x0 = e?.clientX ?? 0;
    this.y0 = e?.clientY ?? 0;
  }

  protected abstract apply(cam: OrbitCamera, dx: number, dy: number, host: CameraHost): void;

  on_pointermove(e: PointerEvent) {
    // a right-click during a middle drag arrives as a move with the right button down
    if (e.buttons & 2) {
      this.modalEnd(true);
      return;
    }
    const host = this.host;
    if (host === undefined || this.start === undefined) {
      return;
    }
    host.camera.load(this.start);
    this.apply(host.camera, e.clientX - this.x0, e.clientY - this.y0, host);
    host.cameraChanged();
  }

  on_pointerup() {
    this.modalEnd(false);
  }

  on_pointercancel() {
    this.modalEnd(true);
  }

  override modalEnd(wasCancelled?: boolean) {
    const host = this.host;
    if (wasCancelled && host !== undefined && this.start !== undefined) {
      host.camera.load(this.start);
      host.cameraChanged();
    }
    this.host = undefined;
    this.start = undefined;
    super.modalEnd(wasCancelled);
  }
}

export class ViewOrbitOp extends CameraDragOp {
  static tooldef() {
    return {
      uiname: "Orbit View",
      description: "Turn the camera around the point it looks at",
      toolpath: "view3d.orbit",
      is_modal: true,
      undoflag: UndoFlags.NO_UNDO,
      inputs: {},
      outputs: {},
    };
  }
  protected apply(cam: OrbitCamera, dx: number, dy: number) {
    cam.orbit(-dx * ORBIT_SPEED, dy * ORBIT_SPEED);
  }
}

export class ViewPanOp extends CameraDragOp {
  static tooldef() {
    return {
      uiname: "Pan View",
      description: "Slide the camera sideways and up or down",
      toolpath: "view3d.pan",
      is_modal: true,
      undoflag: UndoFlags.NO_UNDO,
      inputs: {},
      outputs: {},
    };
  }
  protected apply(cam: OrbitCamera, dx: number, dy: number, host: CameraHost) {
    cam.pan(dx, dy, host.viewHeight());
  }
}

export class ViewDollyOp extends CameraDragOp {
  static tooldef() {
    return {
      uiname: "Dolly View",
      description: "Move the camera toward or away from the point it looks at",
      toolpath: "view3d.dolly",
      is_modal: true,
      undoflag: UndoFlags.NO_UNDO,
      inputs: {},
      outputs: {},
    };
  }
  protected apply(cam: OrbitCamera, _dx: number, dy: number) {
    cam.dolly(Math.exp(dy * DOLLY_SPEED));
  }
}

for (const cls of [ViewOrbitOp, ViewPanOp, ViewDollyOp]) {
  ToolOp.register(cls as unknown as Parameters<typeof ToolOp.register>[0]);
}
