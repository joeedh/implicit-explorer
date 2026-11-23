import { ToolOp, StringProperty, nodegraph, type CanRunResult } from "../../pathux_core.js";
import { ExprNodeBase, specProblem, type ExprInput } from "../../graph/nodes/expr_node.js";
import type { WireType } from "../../graph/sockets.js";
import { DocumentToolOp } from "../undo.js";
import type { AppToolContext } from "../context.js";

export interface ExprSpec {
  inputs: ExprInput[];
  output: WireType;
}

function target(ctx: AppToolContext, graphPath: string, nodeId: string): ExprNodeBase | string {
  const graph: unknown = ctx.api.getValue(ctx, graphPath);
  if (!(graph instanceof nodegraph.Graph)) {
    return `"${graphPath}" isn't a graph`;
  }
  const refusal = graph.structuralEditsRefused();
  if (refusal !== undefined) {
    return refusal;
  }
  const node = graph.nodeIdMap.get(JSON.parse(nodeId) as nodegraph.GraphId);
  return node instanceof ExprNodeBase ? node : "That node isn't an expression";
}

/** Changes an expression node's inputs and output type; links that still fit are kept. */
export class ExprSetSpecOp extends DocumentToolOp<{ graphPath: StringProperty; nodeId: StringProperty; spec: StringProperty }> {
  static tooldef() {
    return {
      uiname: "Edit Expression Sockets",
      toolpath: "expr.set_spec",
      description: "Change an expression node's inputs and output type",
      inputs: {
        graphPath: new StringProperty("").setDescription("Datapath of the graph holding the node"),
        nodeId: new StringProperty("").setDescription("Id of the expression node, JSON-encoded"),
        spec: new StringProperty("").setDescription("The new inputs and output type, JSON-encoded"),
      },
    };
  }

  static override canRun(ctx: AppToolContext, toolop?: ToolOp): CanRunResult {
    const op = toolop as ExprSetSpecOp | undefined;
    if (op === undefined) {
      return true;
    }
    const node = target(ctx, op.inputs.graphPath.getValue(), op.inputs.nodeId.getValue());
    return typeof node === "string" ? { reason: node } : true;
  }

  exec(ctx: AppToolContext) {
    const node = target(ctx, this.inputs.graphPath.getValue(), this.inputs.nodeId.getValue());
    if (typeof node === "string") {
      throw new Error(node);
    }
    const spec = JSON.parse(this.inputs.spec.getValue()) as ExprSpec;
    const problem = specProblem(node.family, spec.inputs, spec.output);
    if (problem !== undefined) {
      throw new Error(problem);
    }
    node.applySpec(spec.inputs, spec.output);
    ctx.api.notifyChange();
    ctx.state.graphChanged();
  }
}
ToolOp.register(ExprSetSpecOp as unknown as Parameters<typeof ToolOp.register>[0]);
