import { simple, type IAreaDef } from "../../pathux.js";
import { PlaceholderGraphEditor } from "../placeholder_editor.js";

export class ShaderEditor extends PlaceholderGraphEditor {
  readonly blurb = "Shader graph";

  static define(): IAreaDef {
    return {
      tagname: "shader-editor-x",
      areaname: "shader_editor",
      uiname: "Shader Graph",
      description: "Node graph that defines a material's surface shading",
    };
  }
}
simple.Editor.register(ShaderEditor);
