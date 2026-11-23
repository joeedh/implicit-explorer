import { ToolOp, StringProperty, IntProperty } from "../../pathux_core.js";
import { DocumentToolOp } from "../undo.js";
import type { AppToolContext } from "../context.js";

export class AddMaterialOp extends DocumentToolOp<{ name: StringProperty }> {
  static tooldef() {
    return {
      uiname: "Add Material",
      toolpath: "material.add",
      description: "Add a new material with an empty shader graph",
      inputs: {
        name: new StringProperty("Material").setDescription("Name of the new material"),
      },
    };
  }

  exec(ctx: AppToolContext) {
    const doc = ctx.state.document;
    const mat = doc.addMaterial(this.inputs.name.getValue());
    doc.activeMaterialId = mat.id;
    ctx.api.notifyChange("document.materials");
  }
}
ToolOp.register(AddMaterialOp as unknown as Parameters<typeof ToolOp.register>[0]);

export class RemoveMaterialOp extends DocumentToolOp<{ id: IntProperty }> {
  static tooldef() {
    return {
      uiname: "Remove Material",
      toolpath: "material.remove",
      description: "Remove a material; surfaces using it fall back to the default material",
      inputs: {
        id: new IntProperty(-1).setDescription("ID of the material to remove (-1 removes the active material)"),
      },
    };
  }

  exec(ctx: AppToolContext) {
    const doc = ctx.state.document;
    const id = this.inputs.id.getValue();
    doc.removeMaterial(id < 0 ? doc.activeMaterialId : id);
    ctx.api.notifyChange("document.materials");
  }
}
ToolOp.register(RemoveMaterialOp as unknown as Parameters<typeof ToolOp.register>[0]);
