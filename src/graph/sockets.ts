import { FloatProperty, PropFlags, Vec3Property, Vector3, nodegraph, nstructjs } from "../pathux_core.js";

type SocketDir = nodegraph.SocketDir;
type NodeSocketBase = nodegraph.NodeSocketBase;

/** The wire types app sockets carry; the codegen dispatches on these. */
export type WireType = "float" | "vec3" | "color" | "sdf" | "surface";

/** The WGSL type each wire type is emitted as. */
export const WGSL_TYPE: Record<WireType, string> = {
  float: "f32",
  vec3: "vec3f",
  color: "vec3f",
  sdf: "SdfHit",
  surface: "Surface",
};

export interface SocketOpts {
  uiName?: string;
  /** The tooltip. Every socket should have one. */
  description?: string;
  /** For an input whose node supplies its own value while it's unlinked: hides the editor. */
  noDefault?: boolean;
}

/** An output's default is never read, and some inputs' aren't; path.ux hides a read-only one. */
function hideDefault(prop: FloatProperty | Vec3Property, dir: SocketDir, opts: SocketOpts) {
  if (dir === "out" || opts.noDefault === true) {
    prop.setFlag(PropFlags.READ_ONLY, true);
  }
}

/**
 * The (source → destination) wire conversions the app allows, with the WGSL that performs
 * each. Socket coercion and the codegen share this table, so a link the editor accepts
 * always compiles; the codegen re-checks it because createGroup can wire unchecked links.
 */
export const COERCIONS: Partial<Record<WireType, Partial<Record<WireType, (expr: string) => string>>>> = {
  float: { vec3: (e) => `vec3f(${e})`, color: (e) => `vec3f(${e})` },
  vec3: { color: (e) => e },
  color: { vec3: (e) => e },
};

export function canCoerceWire(from: string, to: string): boolean {
  return from === to || COERCIONS[from as WireType]?.[to as WireType] !== undefined;
}

/** The WGSL converting expr from one wire type to another, or undefined when not allowed. */
export function coerceWgsl(expr: string, from: string, to: string): string | undefined {
  if (from === to) {
    return expr;
  }
  return COERCIONS[from as WireType]?.[to as WireType]?.(expr);
}

export class ScalarSocket extends nodegraph.NodeSocketBase<"float", number, FloatProperty> {
  static STRUCT = nstructjs.inlineRegister(this, `implicit.ScalarSocket {}`);

  static socketDef(): nodegraph.SocketTypeDef {
    return { typeName: "ScalarSocket", type: "float", uiName: "Float", color: "#a8adb3" };
  }

  constructor(dir: SocketDir = "in", opts: SocketOpts = {}, value = 0) {
    super(dir);
    this.defaultProp = new FloatProperty(value)
      .setUIName(opts.uiName ?? "")
      .setDescription(opts.description ?? "")
      .noUnits();
    hideDefault(this.defaultProp, dir, opts);
  }
}
nodegraph.registerSocketType(ScalarSocket);

class Vec3SocketBase<T extends "vec3" | "color"> extends nodegraph.NodeSocketBase<T, Vector3, Vec3Property> {
  constructor(dir: SocketDir, opts: SocketOpts, value: readonly number[]) {
    super(dir);
    this.defaultProp = new Vec3Property([...value])
      .setUIName(opts.uiName ?? "")
      .setDescription(opts.description ?? "")
      .noUnits();
    hideDefault(this.defaultProp, dir, opts);
  }

  /**
   * A copy of the value. Loading a node keeps this value, writes the definition's default into
   * the property and puts the value back. With the property's own vector, that would keep the
   * default and lose what the user set.
   */
  override getValue(): Vector3 | undefined {
    const v = super.getValue();
    return v === undefined ? undefined : new Vector3(v);
  }

  protected override canCoerceFrom(type: string): boolean {
    return canCoerceWire(type, this.type);
  }

  protected override convertFrom(b: NodeSocketBase): Vector3 | undefined {
    const v = b.dir === "in" ? b.defaultProp.getValue() : b.getValue();
    if (typeof v === "number") {
      return new Vector3([v, v, v]);
    }
    return v instanceof Vector3 || Array.isArray(v) ? new Vector3(v as number[]) : undefined;
  }
}

export class VectorSocket extends Vec3SocketBase<"vec3"> {
  static STRUCT = nstructjs.inlineRegister(this, `implicit.VectorSocket {}`);

  static socketDef(): nodegraph.SocketTypeDef {
    return { typeName: "VectorSocket", type: "vec3", uiName: "Vector", color: "#7f8fd6" };
  }

  constructor(dir: SocketDir = "in", opts: SocketOpts = {}, value: readonly number[] = [0, 0, 0]) {
    super(dir, opts, value);
  }
}
nodegraph.registerSocketType(VectorSocket);

export class ColorSocket extends Vec3SocketBase<"color"> {
  static STRUCT = nstructjs.inlineRegister(this, `implicit.ColorSocket {}`);

  static socketDef(): nodegraph.SocketTypeDef {
    return { typeName: "ColorSocket", type: "color", uiName: "Color", color: "#d6c25a" };
  }

  constructor(dir: SocketDir = "in", opts: SocketOpts = {}, value: readonly number[] = [0.8, 0.8, 0.8]) {
    super(dir, opts, value);
    this.defaultProp.setIsColor();
  }
}
nodegraph.registerSocketType(ColorSocket);

/**
 * A distance field. It has no editable default: its value only exists inside the generated
 * shader, so the dummy property is read-only and an unconnected input is an empty field.
 */
export class SdfSocket extends nodegraph.NodeSocketBase<"sdf", number, FloatProperty> {
  static STRUCT = nstructjs.inlineRegister(this, `implicit.SdfSocket {}`);

  static socketDef(): nodegraph.SocketTypeDef {
    return { typeName: "SdfSocket", type: "sdf", uiName: "Shape", color: "#e3a24a" };
  }

  constructor(dir: SocketDir = "in", opts: SocketOpts = {}) {
    super(dir);
    this.useDefaultValue = false;
    this.defaultProp = new FloatProperty(0)
      .setUIName(opts.uiName ?? "")
      .setDescription(opts.description ?? "")
      .setFlag(PropFlags.READ_ONLY, true);
  }
}
nodegraph.registerSocketType(SdfSocket);

/** A material's shading result. Like SdfSocket, it only exists in the shader. */
export class SurfaceSocket extends nodegraph.NodeSocketBase<"surface", number, FloatProperty> {
  static STRUCT = nstructjs.inlineRegister(this, `implicit.SurfaceSocket {}`);

  static socketDef(): nodegraph.SocketTypeDef {
    return { typeName: "SurfaceSocket", type: "surface", uiName: "Surface", color: "#5ec29a" };
  }

  constructor(dir: SocketDir = "in", opts: SocketOpts = {}) {
    super(dir);
    this.useDefaultValue = false;
    this.defaultProp = new FloatProperty(0)
      .setUIName(opts.uiName ?? "")
      .setDescription(opts.description ?? "")
      .setFlag(PropFlags.READ_ONLY, true);
  }
}
nodegraph.registerSocketType(SurfaceSocket);

/** The socket classes app graphs may use, by wire type. Anything else is refused at the boundary. */
export const APP_SOCKETS = {
  float: ScalarSocket,
  vec3: VectorSocket,
  color: ColorSocket,
  sdf: SdfSocket,
  surface: SurfaceSocket,
} as const;

export function isAppSocketType(typeName: string): boolean {
  return Object.values(APP_SOCKETS).some((cls) => cls.socketDef().typeName === typeName);
}
