import { nodegraph } from "../../pathux_core.js";
import type { Document } from "../document/document.js";
import { RenderSettings } from "../document/render_settings.js";
import { restoreDocument, snapshotDocument } from "./snapshot.js";

function plain(graph: nodegraph.Graph) {
  (graph as unknown as { idgen: number }).idgen = 0;
  // an undone removal puts a node back at the end
  graph.nodes.sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
  for (const n of graph.nodes) {
    n.pos[0] = n.pos[1] = n.size[0] = n.size[1] = 0;
    if (n instanceof nodegraph.GroupNode) {
      // a hash of the definition, node positions included
      n.syncedHash = "";
      plain(n.subgraph);
    }
  }
}

/**
 * What a document draws, as bytes to compare: without the render settings, where nodes are, and what
 * an undone edit leaves changed (the counters, and the order of the nodes).
 */
export function documentContent(doc: Document): Uint8Array {
  const copy = restoreDocument(snapshotDocument(doc));
  copy.renderSettings = new RenderSettings();
  copy.nextMaterialId = copy.activeMaterialId = 0;
  for (const [graph] of copy.rootGraphs()) {
    plain(graph);
  }
  for (const { def } of copy.groups.entries) {
    plain(def.subgraph);
  }
  return snapshotDocument(copy);
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
