import { Area, nstructjs, NodeEditor, type IAreaDef } from "../../pathux.js";
import type { Document } from "../../core/document/document.js";
import { GraphFamily } from "../../core/document/families.js";
import { GraphEditor, type GraphBinding } from "../graph_editor/graph_editor.js";

/** The implicit-function graph: the nodes that build the shape. */
export class ImplicitEditor extends GraphEditor {
  readonly family = GraphFamily.IMPLICIT;

  bindingFor(doc: Document): GraphBinding {
    return { graph: doc.implicitGraph, path: "document.implicitGraph" };
  }

  static define(): IAreaDef {
    return {
      tagname: "implicit-editor-x",
      areaname: "implicit_editor",
      uiname: "Implicit Graph",
      description: "Node graph that defines the implicit surface (signed distance function)",
      icon: -1,
    };
  }
}
// The struct name is the phase 2 one, kept so saved layouts still load.
ImplicitEditor.STRUCT = nstructjs.STRUCT.inherit(ImplicitEditor, NodeEditor, "ImplicitEditor") + "\n}\n";
nstructjs.register(ImplicitEditor);
Area.register(ImplicitEditor);
