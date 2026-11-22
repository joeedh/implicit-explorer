import { nodegraph } from "../../pathux_core.js";

type Node = nodegraph.Node;
type NodePropName = nodegraph.NodePropName;

function groupOwner(node: Node): nodegraph.GroupNode | undefined {
  const owner = node.graph?.groupOwner;
  return owner instanceof nodegraph.GroupNode ? owner : undefined;
}

/**
 * The node that `node` was copied from, one level toward the definitions: the same id in
 * the definition its owning instance is bound to. A nested instance copy is not bound to
 * a definition, so its counterpart is found through its owner's counterpart instead.
 */
export function counterpart(node: Node, depth = 0): Node | undefined {
  const owner = groupOwner(node);
  if (owner === undefined || depth > 64) {
    return undefined;
  }
  const def = owner.definition;
  if (def !== undefined) {
    return def.subgraph.nodeIdMap.get(node.id);
  }
  const ownerSource = counterpart(owner, depth + 1);
  return ownerSource instanceof nodegraph.GroupNode ? ownerSource.subgraph.nodeIdMap.get(node.id) : undefined;
}

/**
 * A prop or socket default's current value. path.ux's nodePropValue reads through one
 * level of group definition; this follows the chain at any nesting depth, so a value
 * edited inside a nested definition shows up live in every instance. An override (a prop
 * with wasSet) on the way wins over the definitions behind it.
 */
export function readNodeProp(node: Node, key: string): unknown {
  const k = key as unknown as NodePropName;
  let n: Node | undefined = node;
  let last: unknown = undefined;

  for (let depth = 0; n !== undefined && depth < 64; depth++) {
    const target = nodegraph.nodePropTarget(n, k);
    if (target === undefined) {
      break;
    }
    if (target.wasSet) {
      return target.getValue();
    }
    last = target.getValue();
    n = counterpart(n);
  }
  return last;
}
