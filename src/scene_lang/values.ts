import type { Document } from "../core/document/document.js";
import type { GraphFamily } from "../core/document/families.js";
import type { nodegraph } from "../pathux_core.js";
import type { ExprType } from "../graph/expr/index.js";
import type { WireType } from "../graph/sockets.js";
import { functionOf, type Callable, type NodeFunction, type ParamSpec } from "./names.js";
import type { Range } from "./messages.js";

/** Two to four numbers. The nodes only take three. */
export type Vec = readonly number[];

/** An Expression node, for math on values that aren't known while compiling. */
export interface ExprFunction extends Callable {
  kind: "expr";
  expr: FieldExpr;
}

/** A node group. Its body is evaluated once, with ParamsFunction's outputs for its parameters. */
export interface GroupFunction extends Callable {
  kind: "group";
  family: GraphFamily;
  params: readonly GroupParam[];
  /** What each output is linked to inside the group. */
  results: Map<string, WireValue>;
  range: Range;
  /** The body has errors, which are reported. */
  failed: boolean;
  /** Set for a group that's taken from a file of the app's, and has no body here. */
  stored?: StoredGroup;
}

/** A group in a file that the app saved. */
export interface StoredGroup {
  path: string;
  document: Document;
  ref: string;
  /** The settings that the group exposes, with the parameters that fill them. */
  filled: FilledSetting[];
}

/** The parameters of a group as its body sees them: the outputs of the Group Input node. */
export interface ParamsFunction extends Callable {
  kind: "params";
  params: readonly GroupParam[];
}

export interface GroupParam extends ParamSpec {
  /** Its default. */
  value: Value | undefined;
  /** The settings in the body that take it, which a call has to write one by one. */
  uses: SettingUse[];
}

/** A node's setting that a group's parameter fills. */
export interface SettingUse {
  kind: "setting";
  param: GroupParam;
  fn: Callable;
  spec: ParamSpec;
}

/** A setting of a node in a group's definition that one of the group's parameters fills. */
export interface FilledSetting extends SettingUse {
  nodeId: nodegraph.GraphId;
}

/** What an argument holds: a value for the node to store, or something to link or fill in. */
export type Held = number | boolean | string | Vec | WireValue | MaterialValue | SettingUse;

/**
 * A node a scene asks for. Two uses of one NodeCall in a graph share a node, so its identity
 * matters: a let used twice is one call, and calling an fn twice makes two.
 */
export interface NodeCall {
  fn: NodeFunction | ExprFunction | GroupFunction | ParamsFunction;
  args: Map<string, Held>;
  /** A group call's arguments before conversion, since each setting converts its own. */
  given?: Map<string, Value>;
  /** Undefined for the points and a group's parameters, which no one call makes. */
  range: Range | undefined;
}

/** One output of a node. */
export interface WireValue {
  kind: "wire";
  type: WireType;
  call: NodeCall;
  out: string;
  /** What the scene calls it, to name a script's input after. */
  name?: string;
}

export interface MaterialValue {
  kind: "material";
  name: string;
  /** Undefined when it failed, which is reported. */
  surface: WireValue | undefined;
  range: Range;
}

/**
 * A number or vector known while compiling. In math with a field, one without a name is written into
 * the script. One with a name becomes an input, so it can change without building the shader again.
 * The name is "" when it was worked out from names.
 */
export type NumValue = { kind: "num"; value: number; name?: string };
export type VecValue = { kind: "vec"; value: Vec; name?: string };

/** Math that the shader does. A let is one object, however often it's used. */
export type FieldExpr =
  | { kind: "const"; value: NumValue | VecValue | { kind: "bool"; value: boolean } }
  | { kind: "wire"; wire: WireValue }
  | { kind: "let"; name: string; value: FieldExpr }
  | { kind: "unary"; op: "-" | "!"; arg: FieldExpr }
  | { kind: "binary"; op: string; left: FieldExpr; right: FieldExpr }
  | { kind: "call"; callee: string; args: FieldExpr[] }
  /** A shape's distance at a point. */
  | { kind: "shape"; shape: WireValue; point: FieldExpr }
  | { kind: "swizzle"; base: FieldExpr; comps: string };

export interface FieldValue {
  kind: "field";
  type: Exclude<ExprType, { kind: "sdf" }>;
  expr: FieldExpr;
  range: Range;
  /** The Expression node for all of it, once something links it (fields.ts). */
  wire?: WireValue;
}

export type Value =
  | NumValue
  | VecValue
  | { kind: "bool"; value: boolean }
  | { kind: "str"; value: string }
  | { kind: "list"; items: Value[] }
  | WireValue
  | FieldValue
  /** A node with several outputs, before one is picked. */
  | { kind: "outputs"; call: NodeCall }
  | MaterialValue
  /** A group's parameter of a type that can't be linked. */
  | { kind: "param"; param: GroupParam }
  /** The result of something that failed and is already reported. It never causes another message. */
  | { kind: "error" };

export const ERROR: Value = { kind: "error" };

export const num = (value: number): NumValue => ({ kind: "num", value });
export const vec = (value: Vec): VecValue => ({ kind: "vec", value });

const TYPE_LABELS: Record<WireType, string> = {
  float: "a number that changes over space",
  vec3: "a vector that changes over space",
  color: "a color",
  sdf: "a shape",
  surface: "a surface",
};

/** What to call a value in a message. */
export function describe(v: Value): string {
  switch (v.kind) {
    case "num":
      return "a number";
    case "bool":
      return "true or false";
    case "str":
      return "text";
    case "vec":
      return v.value.length === 3 ? "a vector" : `a vector of ${v.value.length} numbers`;
    case "list":
      return "a list";
    case "wire":
      return v.call.fn.kind === "params" && v.type !== "sdf" && v.type !== "surface" ? `the parameter ${v.out}` : TYPE_LABELS[v.type];
    case "field": {
      const { kind, size } = v.type;
      const what = kind === "bool" ? "true or false" : size === 1 ? "a number" : size === 3 ? "a vector" : `a vector of ${size} numbers`;
      return `${what} that changes over space`;
    }
    case "outputs":
      return `the outputs of ${v.call.fn.name}`;
    case "material":
      return "a material";
    case "param":
      return `the parameter ${v.param.key}`;
    case "error":
      return "an error";
  }
}

/** The value of a call: its output, or all of them when there are several. */
export function resultOf(call: NodeCall): Value {
  const [first, ...rest] = call.fn.outputs;
  return rest.length > 0 ? { kind: "outputs", call } : { kind: "wire", type: first.type, call, out: first.key };
}

/** The group parameter a value is, when it's nothing but that. */
export function paramOf(v: Value): GroupParam | undefined {
  if (v.kind === "param") {
    return v.param;
  }
  return v.kind === "wire" && v.call.fn.kind === "params" ? v.call.fn.params.find((p) => p.key === v.out) : undefined;
}

/** The points a scene can name, each an output of a node: [node type, output]. */
const POINTS: Record<string, [string, string]> = {
  p: ["ImpPosition", "position"],
  P: ["ShdGeometry", "position"],
  Plocal: ["ShdGeometry", "local"],
  N: ["ShdGeometry", "normal"],
  V: ["ShdGeometry", "view"],
};

export const POINT_NAMES = Object.keys(POINTS);

/** The name of the point a wire is, if it's one. Scripts use the same names. */
export function pointName(w: WireValue): string | undefined {
  return POINT_NAMES.find((n) => w.call.fn === functionOf(POINTS[n][0]) && w.out === POINTS[n][1]);
}

/** Whether a wire is the point that a noise in either graph reads by itself when its Vector isn't linked. */
export function isDefaultPoint(w: WireValue): boolean {
  const name = pointName(w);
  return name === "p" || name === "Plocal";
}

/** The points' values, with one shared node per node type. */
export function pointValues(): Map<string, Value> {
  const calls = new Map<string, NodeCall>();
  const out = new Map<string, Value>();
  for (const name in POINTS) {
    const [typeName, key] = POINTS[name];
    const call = calls.get(typeName) ?? { fn: functionOf(typeName), args: new Map(), range: undefined };
    calls.set(typeName, call);
    out.set(name, { kind: "wire", type: "vec3", call, out: key });
  }
  return out;
}
