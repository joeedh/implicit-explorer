import type { nodegraph } from "../../pathux_core.js";
import { GraphFamily } from "../../core/document/families.js";
import type { WireType } from "../sockets.js";
import type { EmitOutputs } from "./context.js";

type Node = nodegraph.Node;

export interface Line {
  text: string;
  node: Node | undefined;
}

/**
 * One generated WGSL function. Nodes are emitted into it as lets, at most once in each mode:
 * plain, and dual (value and gradient, plan 0008).
 */
export class Scope {
  readonly lines: Line[] = [];
  readonly memo = new Map<Node, EmitOutputs>();
  readonly visiting = new Set<Node>();
  readonly dualMemo = new Map<Node, EmitOutputs>();
  readonly dualVisiting = new Set<Node>();
  /**
   * Nodes that some gradient needs. A plain request for one emits it in dual mode and reads
   * the values from that, so the node's code runs once.
   */
  readonly dualFirst = new Set<Node>();
  /** Scopes this one calls, once per call site. */
  readonly calls: Scope[] = [];
  emissions = 0;
  result = "";

  constructor(
    readonly name: string,
    readonly header: string,
    readonly family: GraphFamily,
    readonly resultType: WireType
  ) {}

  get p(): string {
    return this.family === GraphFamily.IMPLICIT ? "p" : "si.P";
  }
}

/** The WGSL of an empty value of a wire type, for inputs that can't be emitted. */
export function fallback(type: string, scope: Scope): string {
  switch (type as WireType) {
    case "float":
      return "0.0";
    case "vec3":
    case "color":
      return "vec3f(0.0)";
    case "sdf":
      return `sdf_empty(${scope.p})`;
    case "surface":
      return "surface_default(si.N)";
  }
  return "0.0";
}
