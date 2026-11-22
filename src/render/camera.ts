import { nstructjs, Vector3, type StructReader } from "../pathux_core.js";

export type Vec3 = [number, number, number];

const DEG = Math.PI / 180;
const PITCH_LIMIT = 89;

function normalize(v: Vec3): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export interface CameraBasis {
  eye: Vec3;
  /** Unit vectors; forward points from the eye toward the target. */
  right: Vec3;
  up: Vec3;
  forward: Vec3;
}

/**
 * A camera orbiting a target point, Y up. It is view state: saved with the render editor
 * that owns it (in the screen block), not in the Document, and not undoable.
 */
export class OrbitCamera {
  target = new Vector3([0, 0, 0]);
  /** Degrees about +Y; 0 puts the eye on +Z. The default looks across the default sun. */
  yaw = -40;
  /** Degrees above the horizon, kept within ±89. */
  pitch = 15;
  distance = 6;
  /** Vertical field of view in degrees. */
  fov = 40;

  static STRUCT = nstructjs.inlineRegister(
    this,
    `
implicit.OrbitCamera {
  target   : vec3;
  yaw      : float;
  pitch    : float;
  distance : float;
  fov      : float;
}`
  );

  loadSTRUCT(reader: StructReader<this>) {
    reader(this);
    this.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, this.pitch));
  }

  copy(): OrbitCamera {
    const c = new OrbitCamera();
    c.load(this);
    return c;
  }

  load(other: OrbitCamera): this {
    this.target = new Vector3(other.target);
    this.yaw = other.yaw;
    this.pitch = other.pitch;
    this.distance = other.distance;
    this.fov = other.fov;
    return this;
  }

  basis(): CameraBasis {
    const cy = Math.cos(this.yaw * DEG);
    const sy = Math.sin(this.yaw * DEG);
    const cp = Math.cos(this.pitch * DEG);
    const sp = Math.sin(this.pitch * DEG);
    const t: Vec3 = [this.target[0], this.target[1], this.target[2]];
    const offset: Vec3 = [cp * sy * this.distance, sp * this.distance, cp * cy * this.distance];
    const eye: Vec3 = [t[0] + offset[0], t[1] + offset[1], t[2] + offset[2]];
    const forward = normalize([-offset[0], -offset[1], -offset[2]]);
    const right = normalize(cross(forward, [0, 1, 0]));
    const up = cross(right, forward);
    return { eye, right, up, forward };
  }

  /** Turns the camera around its target by the given degrees. */
  orbit(dYaw: number, dPitch: number) {
    this.yaw = (((this.yaw + dYaw) % 360) + 360) % 360;
    this.pitch = Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, this.pitch + dPitch));
  }

  /** Moves the target so the point under the cursor follows a drag of (dx, dy) pixels. */
  pan(dx: number, dy: number, viewHeightPx: number) {
    const { right, up } = this.basis();
    const scale = (2 * this.distance * Math.tan((this.fov * DEG) / 2)) / Math.max(viewHeightPx, 1);
    for (let i = 0; i < 3; i++) {
      this.target[i as 0 | 1 | 2] += (-right[i] * dx + up[i] * dy) * scale;
    }
  }

  /** Scales the distance to the target; factors below 1 move closer. */
  dolly(factor: number) {
    this.distance = Math.max(1e-3, Math.min(1e5, this.distance * factor));
  }
}
