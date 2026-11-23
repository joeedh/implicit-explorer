import { PropSubTypes, StringProperty, Vec3Property, nodegraph, type ToolProperty } from "../pathux_core.js";
import { Document } from "../core/document/document.js";
import type { Material } from "../core/document/material.js";
import { ShdOutput, ShdPrincipled } from "../graph/nodes/index.js";

type Node = nodegraph.Node;
type Graph = nodegraph.Graph;

/** What an input or property can be given: a value, a node's only output, or a named output. */
export type Feed = number | boolean | string | readonly number[] | Node | readonly [Node, string];

function outputOf(feed: Feed): nodegraph.NodeSocketBase | undefined {
  if (feed instanceof nodegraph.Node) {
    const outs = Object.values(feed.outputs);
    if (outs.length !== 1) {
      throw new Error(`${feed.constructor.name} has ${outs.length} outputs; name one`);
    }
    return outs[0];
  }
  if (Array.isArray(feed) && feed[0] instanceof nodegraph.Node) {
    return feed[0].outputs[feed[1] as string];
  }
  return undefined;
}

/** Sets a node's inputs and properties by key. An unknown key is an error. */
export function feed(graph: Graph, node: Node, feeds: Record<string, Feed>) {
  for (const key in feeds) {
    const value = feeds[key];
    const src = outputOf(value);
    const input = node.inputs[key];
    if (src !== undefined && input !== undefined) {
      graph.connect(src, input);
    } else if (src === undefined && input !== undefined) {
      input.defaultProp.setValue(value as never);
    } else if (src === undefined && node.props[key] !== undefined) {
      node.props[key].setValue(value as never);
    } else {
      throw new Error(`${node.constructor.name} has no "${key}" to set`);
    }
  }
}

export function add<T extends Node>(graph: Graph, node: T, feeds: Record<string, Feed> = {}): T {
  graph.add(node);
  feed(graph, node, feeds);
  return node;
}

const COLUMN = 200;
const GAP = 40;
/* Heights the editor draws, as measured in the app. */
const HEADER = 30;
const ROW = 20;
const VECTOR = 140;

function propHeight(prop: ToolProperty): number {
  if (prop instanceof Vec3Property) {
    return (prop.subtype ?? 0) & PropSubTypes.COLOR ? 50 : VECTOR;
  }
  // the script box grows with its text, which wraps at about 18 characters
  return prop instanceof StringProperty ? 40 + 1.2 * prop.getValue().length : 2 * ROW;
}

/** About how tall the editor draws a node. An input without a value to edit is one row. */
function heightOf(node: Node): number {
  let h = HEADER + ROW * Object.keys(node.outputs).length;
  for (const s of Object.values(node.inputs)) {
    h += s.edges.length > 0 || !s.useDefaultValue ? ROW : propHeight(s.defaultProp);
  }
  for (const p of Object.values(node.props)) {
    h += propHeight(p);
  }
  return h + (node instanceof nodegraph.GroupNode ? 2 * ROW * (node.definition?.exposed.length ?? 0) : 0);
}

/** Puts nodes in columns by how far they are from the end of the graph, the end on the right. */
export function layout(graph: Graph) {
  // not graph.sort(), whose order has the nodes inside groups and not the groups
  const depths = new Map<Node, number>();
  const depthOf = (node: Node): number => {
    let d = depths.get(node);
    if (d === undefined) {
      const next = Object.values(node.outputs).flatMap((s) => s.edges.map((e) => e.owningNode as Node));
      d = Math.max(-1, ...next.map(depthOf)) + 1;
      depths.set(node, d);
    }
    return d;
  };
  const columns: Node[][] = [];
  for (const node of graph.nodes) {
    (columns[depthOf(node)] ??= []).push(node);
  }
  columns.forEach((nodes, i) => {
    const total = nodes.reduce((sum, n) => sum + heightOf(n) + GAP, -GAP);
    let y = -total / 2;
    for (const node of nodes) {
      node.pos[0] = -i * COLUMN;
      node.pos[1] = Math.round(y);
      y += heightOf(node) + GAP;
    }
  });
}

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
