import { nodegraph } from "../pathux_core.js";
import { GraphFamily } from "../core/document/families.js";
import type { EmitContext, EmitOutputs } from "./codegen/context.js";

/** The family a node type belongs to; "both" types appear in either graph. */
export type NodeFamily = GraphFamily | "both";

/**
 * Base class of every app node. A subclass declares its family and emits its WGSL through
 * the codegen's EmitContext; see docs/plans/0002-graphs-and-codegen.md (Codegen).
 */
export class AppNode extends nodegraph.Node {
  static nodeFamily(): NodeFamily {
    return "both";
  }

  /** Output nodes (one per graph) set this to the family they terminate. */
  static outputOf: GraphFamily | undefined = undefined;

  /** Whether the Add menus list this type. */
  static listed = true;

  /** Called once per scope the node is evaluated in; returns WGSL for each output socket. */
  emit(ctx: EmitContext): EmitOutputs {
    ctx.error(`${this.def.typeName} has no code generator`);
    return {};
  }
}

export type AppNodeClass = typeof AppNode & nodegraph.NodeTypeConstructor;

export function nodeFamilyOf(cls: unknown): NodeFamily | undefined {
  return typeof cls === "function" && (cls as typeof AppNode).prototype instanceof AppNode
    ? (cls as typeof AppNode).nodeFamily()
    : undefined;
}

export function familyAllows(nodeFamily: NodeFamily | undefined, graph: GraphFamily): boolean {
  return nodeFamily === "both" || nodeFamily === graph;
}
