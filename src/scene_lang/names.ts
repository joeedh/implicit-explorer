import {
  BoolProperty,
  EnumProperty,
  IntProperty,
  StringProperty,
  Vec3Property,
  nodegraph,
  type ToolProperty,
} from "../pathux_core.js";
import { AppNode, nodeFamilyOf, type NodeFamily } from "../graph/base.js";
import type { WireType } from "../graph/sockets.js";
import "../graph/nodes/index.js";

/*
 * The language's functions, made from the node classes: a function for each node, with the node's
 * inputs and then its settings as arguments. See docs/plans/0012-scene-language.md.
 */

/** What an argument takes. The wire types are inputs, which can also be linked. */
export type ParamType = WireType | "int" | "bool" | "choice" | "text" | "material";

export interface ParamSpec {
  /** The socket or property key, which is also the argument's name. */
  key: string;
  isInput: boolean;
  type: ParamType;
  uiName: string;
  description: string;
  /** Shapes and surfaces: there's nothing to use in their place. */
  required: boolean;
  /** An input that ignores a stored value, so a constant for it needs a node of its own. */
  linkOnly: boolean;
  /** A single number stands for the same number three times. */
  splat: boolean;
  /** The names a choice takes, with their values. */
  choices: Record<string, number>;
  range: readonly [number, number] | undefined;
  /** As the language writes it; undefined when leaving the argument out isn't the same as giving a value. */
  defaultText: string | undefined;
}

export interface OutputSpec {
  key: string;
  type: WireType;
  description: string;
}

/** Anything called with arguments that makes a node. */
export interface Callable {
  name: string;
  description: string;
  params: readonly ParamSpec[];
  outputs: readonly OutputSpec[];
}

export interface NodeFunction extends Callable {
  kind: "node";
  cls: new () => AppNode;
  family: NodeFamily;
}

/** Names that would collide with a script built-in, or read badly, if they came from the class. */
const NAMES: Record<string, string> = {
  ImpSmoothUnion: "join",
  ImpSmoothSubtract: "cut",
  ImpSmoothIntersect: "clip",
  ImpSetMaterial: "paint",
  ImpTransform: "at",
  ImpExpr: "field",
  MathOp: "math",
  ShdMixSurface: "mixSurface",
  TexSparse: "spot",
};

/** Listed node types without a function, and what makes them instead. */
export const WITHOUT_FUNCTION: Record<string, string> = {
  ImpOutput: "out",
  ShdOutput: "material",
  ImpPosition: "p",
  ShdGeometry: "P, Plocal, N and V",
  ImpExpr: "math on fields, and field",
  ShdExpr: "math on fields",
};

/** Arguments that come first, where the node's own order isn't what one would write. */
const FIRST: Record<string, string[]> = { ImpPlane: ["offset"] };

const SPLAT_KEYS = new Set(["size", "scale", "subsurfaceRadius"]);

function functionName(typeName: string): string {
  const plain = typeName.replace(/^(?:Imp|Shd|Tex|Vec|Math)/, "");
  return NAMES[typeName] ?? plain[0].toLowerCase() + plain.slice(1);
}

/** A choice as it's written: without spaces, starting in lower case. */
function choiceName(key: string): string {
  const joined = key.replace(/ (.)/g, (_, c: string) => c.toUpperCase());
  return joined[0].toLowerCase() + joined.slice(1);
}

/** A number as it's written, without the noise of 32-bit storage. */
export function number(v: number): string {
  return String(Number(v.toPrecision(6)));
}

/** "Red cap" for redCap. */
export function titleOf(name: string): string {
  const words = name.replaceAll("_", " ").replace(/([a-z0-9])([A-Z])/g, (_, a: string, b: string) => `${a} ${b.toLowerCase()}`);
  return words[0].toUpperCase() + words.slice(1);
}

export function propType(key: string, prop: ToolProperty): ParamType {
  if (key === "material") {
    return "material";
  }
  if (prop instanceof EnumProperty) {
    return "choice";
  }
  if (prop instanceof BoolProperty) {
    return "bool";
  }
  if (prop instanceof StringProperty) {
    return "text";
  }
  return prop instanceof Vec3Property ? "vec3" : prop instanceof IntProperty ? "int" : "float";
}

function defaultText(prop: ToolProperty, choices: Record<string, number>): string {
  const v = prop.getValue() as unknown;
  if (prop instanceof EnumProperty) {
    return `"${Object.keys(choices).find((k) => choices[k] === v)}"`;
  }
  if (prop instanceof Vec3Property) {
    return `[${Array.from(prop.getValue(), number).join(", ")}]`;
  }
  return typeof v === "number" ? number(v) : typeof v === "string" ? JSON.stringify(v) : String(v);
}

export function paramSpec(key: string, isInput: boolean, type: ParamType, prop: ToolProperty, linkOnly: boolean): ParamSpec {
  const choices: Record<string, number> = {};
  if (prop instanceof EnumProperty) {
    for (const k in prop.values) {
      choices[choiceName(k)] = Number(prop.values[k]);
    }
  }
  const required = type === "sdf" || type === "surface" || type === "material";
  return {
    key,
    isInput,
    type,
    uiName: prop.uiname ?? key,
    description: prop.description ?? "",
    required,
    linkOnly: linkOnly && !required,
    splat: type === "color" || (type === "vec3" && SPLAT_KEYS.has(key)),
    choices,
    range: isInput ? undefined : (prop as { range?: [number, number] }).range,
    defaultText: required || linkOnly ? undefined : defaultText(prop, choices),
  };
}

function nodeFunction(cls: new () => AppNode, family: NodeFamily): NodeFunction {
  const node = new cls();
  const params = [
    ...Object.entries(node.inputs).map(([k, s]) => paramSpec(k, true, s.type as WireType, s.defaultProp as ToolProperty, !s.defaultIsEditable)),
    ...Object.entries(node.props).map(([k, p]) => paramSpec(k, false, propType(k, p), p, false)),
  ];
  const first = FIRST[node.def.typeName] ?? [];
  const rank = (p: ParamSpec) => (first.includes(p.key) ? first.indexOf(p.key) : first.length);
  return {
    kind: "node",
    name: functionName(node.def.typeName),
    cls,
    family,
    description: node.getDescription(),
    params: params.sort((a, b) => rank(a) - rank(b)),
    outputs: Object.entries(node.outputs).map(([key, s]) => ({ key, type: s.type as WireType, description: s.defaultProp.description ?? "" })),
  };
}

/** How a function is called: its arguments in order, with their defaults. */
export function signature(fn: Callable): string {
  return `${fn.name}(${fn.params.map((p) => (p.defaultText !== undefined ? `${p.key} = ${p.defaultText}` : p.required ? p.key : `${p.key}?`)).join(", ")})`;
}

/** Every node type the Add menus list. */
export function listedNodes(): (new () => AppNode)[] {
  return [...nodegraph.NodeClasses.values()].filter((c) => {
    const cls = c as unknown as typeof AppNode;
    return cls.prototype instanceof AppNode && cls.listed && Object.hasOwn(cls, "graphDef");
  }) as unknown as (new () => AppNode)[];
}

let byName: Map<string, NodeFunction> | undefined;
let byType: Map<string, NodeFunction> | undefined;

function build() {
  byName = new Map();
  byType = new Map();
  for (const cls of listedNodes()) {
    const typeName = (cls as unknown as typeof AppNode).graphDef().typeName;
    const fn = nodeFunction(cls, nodeFamilyOf(cls)!);
    byType.set(typeName, fn);
    if (WITHOUT_FUNCTION[typeName] === undefined) {
      byName.set(fn.name, fn);
    }
  }
}

/** The functions a scene can call, by name. */
export function nodeFunctions(): ReadonlyMap<string, NodeFunction> {
  if (byName === undefined) {
    build();
  }
  return byName!;
}

/** The function for a node type, including those a scene can't call by name. */
export function functionOf(typeName: string): NodeFunction {
  if (byType === undefined) {
    build();
  }
  const fn = byType!.get(typeName);
  if (fn === undefined) {
    throw new Error(`there is no node type ${typeName}`);
  }
  return fn;
}
