import type { nodegraph } from "../pathux_core.js";
import { Document } from "../core/document/document.js";
import type { Material } from "../core/document/material.js";
import { feed, layout, type Feed } from "../graph/build.js";
import { ShdOutput, ShdPrincipled } from "../graph/nodes/index.js";

export { add, feed, layout, type Feed } from "../graph/build.js";

type Graph = nodegraph.Graph;

/** A document with an empty implicit graph and no materials. */
export function emptyDocument(): Document {
  const doc = Document.create();
  for (const node of [...doc.implicitGraph.nodes]) {
    doc.implicitGraph.remove(node);
  }
  doc.materials.length = 0;
  doc.nextMaterialId = 1;
  doc.activeMaterialId = 0;
  return doc;
}

export interface MaterialParts {
  material: Material;
  graph: Graph;
  surface: ShdPrincipled;
  output: ShdOutput;
}

/** Adds a material: a Principled surface with the given settings, linked to the output. */
export function addMaterial(doc: Document, name: string, feeds: Record<string, Feed> = {}): MaterialParts {
  const material = doc.addMaterial(name);
  const graph = material.graph;
  const surface = graph.nodes.find((n) => n instanceof ShdPrincipled) as ShdPrincipled;
  const output = graph.nodes.find((n) => n instanceof ShdOutput) as ShdOutput;
  feed(graph, surface, feeds);
  return { material, graph, surface, output };
}

/** Lays out the graphs of a finished document. Group definitions lay themselves out. */
export function finish(doc: Document): Document {
  for (const [graph] of doc.rootGraphs()) {
    layout(graph);
  }
  return doc;
}
