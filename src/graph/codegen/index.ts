import type { Document } from "../../core/document/document.js";
import { compileScene, type CompiledScene } from "./compile.js";

export * from "./compile.js";
export type { EmitContext, EmitOutputs } from "./context.js";
export { PARAMS_DECL, prelude, WAVELET_DECL } from "./prelude.js";
export { counterpart, readNodeProp } from "./readprop.js";

/** Compiles a document's implicit graph and materials into one module. */
export function compileDocument(doc: Document): CompiledScene {
  return compileScene({
    implicitGraph: doc.implicitGraph,
    materials: doc.materials.map((m) => ({ id: m.id, graph: m.graph, name: m.name })),
  });
}
