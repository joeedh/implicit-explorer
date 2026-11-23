import { Area, Menu, nstructjs, NodeEditor, type Container, type DropBox, type IAreaDef, type MenuTemplate, type PanelManager } from "../../pathux.js";
import { AddMaterialOp } from "../../core/ops/material_ops.js";
import { materialLabels } from "../../core/document/material.js";
import type { Document } from "../../core/document/document.js";
import { GraphFamily } from "../../core/document/families.js";
import { GraphEditor, type GraphBinding } from "../graph_editor/graph_editor.js";
import { MaterialsPanel, materialsKey, runMaterialTool, selectMaterial } from "./materials_panel.js";

/** A material's shader graph. It shows the document's active material. */
export class ShaderEditor extends GraphEditor {
  readonly family = GraphFamily.SHADER;

  private materials: MaterialsPanel | undefined;
  private picker: DropBox | undefined;
  private pickerKey = "";

  bindingFor(doc: Document): GraphBinding | undefined {
    const mat = doc.activeMaterial ?? doc.materials[0];
    // addressed by id, so undo of a graph edit still finds this material if another is deleted
    return mat !== undefined ? { graph: mat.graph, path: `document.materials[${mat.id}].graph` } : undefined;
  }

  override init() {
    super.init();
    const picker = this.headerRow.menu("Material", []) as unknown as DropBox;
    picker.template = () => this.pickerTemplate();
    picker.description = "The material this editor shows. Rename it in the Materials panel";
    this.picker = picker;
  }

  private pickerTemplate(): MenuTemplate {
    const doc = window._appstate.document;
    const template: MenuTemplate = [...materialLabels(doc.materials)].map(([id, label]) => ({
      name: label,
      callback: () => selectMaterial(id),
      tooltip: "Show this material's shader graph",
      id,
    }));
    template.push(Menu.SEP, {
      name: "New material",
      callback: () => runMaterialTool(this.headerRow as unknown as Container, new AddMaterialOp()),
      tooltip: "Add a material with a principled surface",
      id: "new",
    });
    return template;
  }

  override definePanels(panels: PanelManager) {
    super.definePanels(panels);
    panels.panel({
      id: "materials",
      title: "Materials",
      dock: "left",
      minSize: [220, undefined],
      build: (container) => {
        this.materials = new MaterialsPanel(container as unknown as Container);
        this.materials.update(window._appstate.document);
      },
    });
  }

  override update() {
    super.update();
    const doc = window._appstate?.document;
    if (doc === undefined) {
      return;
    }
    this.materials?.update(doc);

    const key = materialsKey(doc);
    if (this.picker !== undefined && key !== this.pickerKey) {
      this.pickerKey = key;
      this.picker.setAttribute("name", materialLabels(doc.materials).get(doc.activeMaterialId) ?? "No material");
    }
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
