import { compileDocument, SIZE_LIMIT, type CompiledScene } from "../graph/codegen/index.js";
import { buildScene, type BuiltScene, type SceneOptions } from "./build.js";
import { nodeKey } from "../graph/node_key.js";
import { hasErrors, sameRange } from "./messages.js";

export interface CheckedScene extends BuiltScene {
  /** The generated code; undefined when the text has errors. */
  compiled: CompiledScene | undefined;
}

/** Builds a scene and generates its shader, and puts the codegen's messages on the text. */
export function checkScene(source: string, options?: SceneOptions): CheckedScene {
  const built = buildScene(source, options);
  if (hasErrors(built.messages)) {
    return { ...built, compiled: undefined };
  }
  const compiled = compileDocument(built.document);
  const messages = [...built.messages];
  for (const { node, message, warning } of compiled.messages) {
    const key = node !== undefined ? nodeKey(built.document, node) : undefined;
    const range = key !== undefined ? built.sourceMap.get(key) : undefined;
    // each instance of a group repeats the messages of its nodes
    if (!messages.some((m) => m.message === message && sameRange(m.range, range))) {
      messages.push({ message, range, warning, trace: [] });
    }
  }
  return { ...built, messages, compiled };
}

/** One line about a scene that compiled. */
export function sceneSummary({ document: doc, compiled }: CheckedScene): string {
  if (compiled === undefined) {
    return "";
  }
  const nodes = [...doc.rootGraphs()].reduce((n, [g]) => n + g.nodes.length, 0);
  const groups = doc.groups.entries.length;
  return `${nodes} nodes, ${doc.materials.length} material${doc.materials.length > 1 ? "s" : ""}${groups > 0 ? `, ${groups} group${groups > 1 ? "s" : ""}` : ""}; shape size ${compiled.expandedSize} of ${SIZE_LIMIT}, materials ${compiled.materialSize} of ${SIZE_LIMIT}`;
}
