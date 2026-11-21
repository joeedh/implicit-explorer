import { Area, nstructjs, NodeEditor, type IAreaDef } from "../../pathux.js";
import type { Document } from "../../core/document/document.js";
import { GraphFamily } from "../../core/document/families.js";
import { GraphEditor, type GraphBinding } from "../graph_editor/graph_editor.js";

/** A material's shader graph. It shows the document's active material. */
export class ShaderEditor extends GraphEditor {
  readonly family = GraphFamily.SHADER;

  bindingFor(doc: Document): GraphBinding | undefined {
    const mat = doc.activeMaterial ?? doc.materials[0];
    // addressed by id, so undo of a graph edit still finds this material if another is deleted
    return mat !== undefined ? { graph: mat.graph, path: `document.materials[${mat.id}].graph` } : undefined;
  }

  override init() {
    super.init();
    this.headerRow.prop("document.activeMaterial.name");
  }

  static define(): IAreaDef {
    return {
      tagname: "shader-editor-x",
      areaname: "shader_editor",
      uiname: "Shader Graph",
      description: "Node graph that defines a material's surface shading",
      icon: -1,
    };
  }
}
// The struct name is the phase 2 one, kept so saved layouts still load.
ShaderEditor.STRUCT = nstructjs.STRUCT.inherit(ShaderEditor, NodeEditor, "ShaderEditor") + "\n}\n";
nstructjs.register(ShaderEditor);
Area.register(ShaderEditor);
