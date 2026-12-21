import type { Document } from "../core/document/document.js";
import type { nodegraph } from "../pathux_core.js";
import { counterpart } from "./codegen/index.js";

/**
 * Names a node of a document in a way that survives saving and loading it. A node inside a group
 * instance has the name of the one it was copied from, in the group's definition.
 */
export function nodeKey(doc: Document, node: nodegraph.Node): string | undefined {
  for (let n: nodegraph.Node | undefined = node; n !== undefined; n = counterpart(n)) {
    const { graph, id } = n;
    if (graph === doc.implicitGraph) {
      return `shape:${id}`;
    }
    const material = doc.materials.find((m) => m.graph === graph);
    const group = doc.groups.entries.find((g) => g.def.subgraph === graph);
    if (material !== undefined || group !== undefined) {
      return material !== undefined ? `material ${material.id}:${id}` : `group ${group!.ref}:${id}`;
    }
  }
  return undefined;
}
