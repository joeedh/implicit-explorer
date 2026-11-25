import { nodegraph } from "../../pathux.js";
import type { GraphContext, GraphEdit, NodeGraphDelegate, EditVerdict } from "../../pathux.js";
import { GraphFamily } from "../../core/document/families.js";
import type { GroupStore } from "../../core/document/groups.js";
import { AppNode, familyAllows, nodeFamilyOf } from "../../graph/base.js";
import { APP_SOCKETS, type WireType } from "../../graph/sockets.js";

/** Boundary socket types each family's groups may declare. */
const BOUNDARY_TYPES: Record<GraphFamily, WireType[]> = {
  [GraphFamily.IMPLICIT]: ["float", "vec3", "color", "sdf"],
  [GraphFamily.SHADER]: ["float", "vec3", "color", "surface"],
};

/** The socket type names a family's groups may declare, as path.ux registers them. */
export function boundarySocketTypes(family: GraphFamily): string[] {
  return BOUNDARY_TYPES[family].map((type) => APP_SOCKETS[type].socketDef().typeName);
}

function graphAt(ctx: GraphContext, path: string): nodegraph.Graph | undefined {
  try {
    const g: unknown = ctx.api.getValue(ctx, path);
    return g instanceof nodegraph.Graph ? g : undefined;
  } catch {
    return undefined;
  }
}

const NO_OUTPUT: EditVerdict = { ok: false, reason: "Output nodes can't go inside a group" };

function isOutput(node: nodegraph.Node | undefined): boolean {
  return node !== undefined && (node.constructor as typeof AppNode).outputOf !== undefined;
}

function inDefinition(graph: nodegraph.Graph | undefined): boolean {
  return graph !== undefined && nodegraph.definitionOfSubgraph(graph) !== undefined;
}

/** Whether a link src → dst would close a loop, following links through groups. */
function closesCycle(src: nodegraph.Node, dst: nodegraph.Node): boolean {
  const seen = new Set<nodegraph.Node>();
  const stack = [dst];
  while (stack.length > 0) {
    const n = stack.pop()!;
    if (n === src) {
      return true;
    }
    if (seen.has(n)) {
      continue;
    }
    seen.add(n);
    for (const k in n.outputs) {
      for (const target of n.outputs[k].resolvedEdges()) {
        let owner = target.owningNode as nodegraph.Node | undefined;
        // a link into a group instance continues from the instance itself
        if (owner instanceof nodegraph.GroupInputNode) {
          owner = owner.graph?.groupOwner;
        }
        if (owner !== undefined) {
          stack.push(owner);
        }
      }
    }
    // links out of an instance's boundary output continue past the instance
    if (n instanceof nodegraph.GroupOutputNode && n.graph?.groupOwner !== undefined) {
      stack.push(n.graph.groupOwner);
    }
  }
  return false;
}

/**
 * Keeps each graph to its family. Wraps path.ux's ToolOpDelegate and refuses edits that
 * would put a wrong-family node, group or boundary socket into the graph, or close a loop.
 * A check must agree with what perform would do, so refusals show mid-gesture.
 */
export class FamilyDelegate implements NodeGraphDelegate {
  constructor(
    private readonly inner: NodeGraphDelegate,
    private readonly family: GraphFamily,
    private readonly groups: () => GroupStore
  ) {}

  undoStepBegin(ctx: GraphContext, shortLabel: string, message: string): Promise<void> {
    return this.inner.undoStepBegin(ctx, shortLabel, message);
  }

  undoStepEnd(ctx: GraphContext): Promise<void> {
    return this.inner.undoStepEnd(ctx);
  }

  perform(ctx: GraphContext, edit: GraphEdit): Promise<void> {
    return this.inner.perform(ctx, edit);
  }

  check(ctx: GraphContext, edit: GraphEdit): EditVerdict {
    const verdict = this.familyCheck(ctx, edit);
    return verdict.ok ? this.inner.check(ctx, edit) : verdict;
  }

  /** Refusal for a node type in this family's graphs, at graphPath. */
  private typeCheck(ctx: GraphContext, typeName: string, graphPath: string, ref?: string): EditVerdict {
    if (typeName === "GroupNode") {
      const entry = ref !== undefined ? this.groups().find(ref, this.family) : undefined;
      return entry !== undefined ? { ok: true } : { ok: false, reason: `There is no ${this.family} group named "${ref}"` };
    }
    const cls = nodegraph.getNodeClass(typeName);
    if (cls === undefined || !(cls.prototype instanceof AppNode) || !(cls as unknown as typeof AppNode).listed) {
      return { ok: false, reason: `"${typeName}" can't be added here` };
    }
    if (!familyAllows(nodeFamilyOf(cls), this.family)) {
      return { ok: false, reason: `That node belongs in the ${nodeFamilyOf(cls)} graph` };
    }
    const graph = graphAt(ctx, graphPath);
    if ((cls as unknown as typeof AppNode).outputOf !== undefined && inDefinition(graph)) {
      return NO_OUTPUT;
    }
    return { ok: true };
  }

  private familyCheck(ctx: GraphContext, edit: GraphEdit): EditVerdict {
    switch (edit.kind) {
      case "addNode":
        return this.typeCheck(ctx, edit.nodeType, edit.graphPath, edit.ref);
      case "replaceNode":
        return this.typeCheck(ctx, edit.newType, edit.graphPath);
      case "addBoundary": {
        const cls = nodegraph.getSocketClass(edit.socketType);
        const appType = Object.entries(APP_SOCKETS).find(([, c]) => c === cls)?.[0] as WireType | undefined;
        if (appType === undefined || !BOUNDARY_TYPES[this.family].includes(appType)) {
          return { ok: false, reason: "Groups here can't have a socket of that type" };
        }
        return { ok: true };
      }
      case "createGroup": {
        const graph = graphAt(ctx, edit.graphPath);
        return edit.nodeIds.some((id) => isOutput(graph?.nodeIdMap.get(id))) ? NO_OUTPUT : { ok: true };
      }
      case "duplicateNode": {
        // only an old file has an output node inside a group
        const graph = graphAt(ctx, edit.graphPath);
        return inDefinition(graph) && isOutput(graph?.nodeIdMap.get(edit.nodeId)) ? NO_OUTPUT : { ok: true };
      }
      case "connect": {
        const graph = graphAt(ctx, edit.graphPath);
        const src = graph?.nodeIdMap.get(edit.srcNode);
        const dst = graph?.nodeIdMap.get(edit.dstNode);
        if (src !== undefined && dst !== undefined && closesCycle(src, dst)) {
          return { ok: false, reason: "That link would make a loop" };
        }
        return { ok: true };
      }
      default:
        return { ok: true };
    }
  }
}
