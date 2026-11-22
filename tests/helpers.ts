import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect } from "vitest";
import { nodegraph } from "../src/pathux_core.js";
import { Document } from "../src/core/document/document.js";
import { writeParams, type CompiledScene } from "../src/graph/codegen/index.js";

type Node = nodegraph.Node;
type Graph = nodegraph.Graph;

/**
 * Compares text against tests/golden/<dir>/<name>.wgsl; UPDATE_GOLDEN=1 rewrites it.
 * `dir` is "wgsl" for the codegen goldens and "lip" for the Lipschitz-check scenes.
 */
export function golden(name: string, text: string, dir = "wgsl") {
  const base = new URL(`./golden/${dir}/`, import.meta.url);
  const file = new URL(`${name}.wgsl`, base);
  if (process.env.UPDATE_GOLDEN === "1") {
    mkdirSync(base, { recursive: true });
    writeFileSync(file, text);
  }
  expect(text).toBe(readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
}

/** An empty document: no default nodes in either graph. */
export function emptyDoc(): Document {
  const doc = Document.create();
  for (const n of [...doc.implicitGraph.nodes]) {
    doc.implicitGraph.remove(n);
  }
  return doc;
}

export function add<T extends Node>(graph: Graph, node: T, x = 0): T {
  node.pos[0] = x;
  graph.add(node);
  return node;
}

export function link(graph: Graph, src: Node, srcKey: string, dst: Node, dstKey: string) {
  graph.connect(src.outputs[srcKey], dst.inputs[dstKey]);
}

export function errors(scene: CompiledScene): string[] {
  return scene.messages.filter((m) => !m.warning).map((m) => m.message);
}

export function params(scene: CompiledScene): Float32Array {
  const out = new Float32Array(scene.paramCount * 4);
  writeParams(scene, out);
  return out;
}
