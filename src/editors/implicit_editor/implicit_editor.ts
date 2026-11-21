import { simple, type IAreaDef } from "../../pathux.js";
import { PlaceholderGraphEditor } from "../placeholder_editor.js";

export class ImplicitEditor extends PlaceholderGraphEditor {
  readonly blurb = "Implicit function graph";

  static define(): IAreaDef {
    return {
      tagname: "implicit-editor-x",
      areaname: "implicit_editor",
      uiname: "Implicit Graph",
      description: "Node graph that defines the implicit surface (signed distance function)",
    };
  }
}
simple.Editor.register(ImplicitEditor);
