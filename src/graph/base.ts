import { nodegraph, type StructReader } from "../pathux_core.js";
import { GraphFamily } from "../core/document/families.js";
import type { DualContext, EmitContext, EmitOutputs } from "./codegen/context.js";
import type { Bound, BoundContext } from "./codegen/bounds.js";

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

  /** Inputs whose gradient this node takes through EmitContext.gradient (plan 0008). */
  static gradientInputs: readonly string[] = [];

  /**
   * Numeric inputs a shape node can take changing from point to point and stay safe to march
   * (plan 0009). Linking a changing value to any other input of a shape node warns.
   */
  static varyingInputs: readonly string[] = [];

  override loadSTRUCT(reader: StructReader<this>): void {
    super.loadSTRUCT(reader);
    this.refreshProps();
  }

  /**
   * Gives a loaded node's props the definition's items, names, descriptions and limits, and
   * keeps the saved values. path.ux keeps the file's own prop objects, so without this an old
   * file's enum never offers a newer item (plan 0009).
   */
  private refreshProps(): void {
    const defs = this.def.props ?? {};
    for (const k in defs) {
      const saved = this.props[k];
      if (saved === undefined || saved.constructor !== defs[k].constructor) {
        continue;
      }
      const fresh = defs[k].copy() as typeof saved;
      fresh.setValue(saved.getValue());
      this._adoptProp(k, fresh);
    }
  }

  /** Whether input name may change from point to point; see varyingInputs. */
  takesVarying(name: string): boolean {
    return (this.constructor as typeof AppNode).varyingInputs.includes(name);
  }

  /**
   * Slope and magnitude bounds of the outputs, from the inputs' (plan 0009). An output left out
   * gets a generic one: steady when nothing feeding it changes over space, unknown otherwise.
   */
  bounds(ctx: BoundContext): Record<string, Bound> | undefined {
    void ctx;
    return undefined;
  }

  /** Called once per scope the node is evaluated in; returns WGSL for each output socket. */
  emit(ctx: EmitContext): EmitOutputs {
    ctx.error(`${this.def.typeName} has no code generator`);
    return {};
  }

  /**
   * Whether this node's value depends on the point being evaluated, other than through its
   * inputs. It must answer with the same ctx.linked tests emit() uses.
   */
  readsPoint(ctx: EmitContext): boolean {
    void ctx;
    return false;
  }

  /**
   * The dual-mode emit: WGSL for each numeric output as a dual number, value and gradient.
   * Undefined means the node can't be differentiated. The codegen then uses its plain value
   * with a zero gradient, and warns.
   */
  emitDual(ctx: DualContext): EmitOutputs | undefined {
    void ctx;
    return undefined;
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
