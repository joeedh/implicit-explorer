import { IntProperty, StringProperty, ToolOp, type CanRunResult } from "../../pathux_core.js";
import { DocumentToolOp } from "../undo.js";
import type { AppToolContext } from "../context.js";

type AnyOp = Parameters<typeof ToolOp.register>[0];

function changed(ctx: AppToolContext) {
  ctx.api.notifyChange("document.materials");
}

/** A tool on one material, by default the active one. */
class MaterialTargetOp extends DocumentToolOp<{ id: IntProperty }> {
  /** The id the first run resolved to. The active material isn't part of undo, so a redo can't ask again. */
  private resolved: number | undefined;

  protected target(ctx: AppToolContext): number {
    if (this.resolved === undefined) {
      const id = this.inputs.id.getValue();
      this.resolved = id < 0 ? ctx.document.activeMaterialId : id;
    }
    return this.resolved;
  }
}

export class AddMaterialOp extends DocumentToolOp<{ name: StringProperty }> {
  static tooldef() {
    return {
      uiname: "Add Material",
      toolpath: "material.add",
      description: "Add a new material, with a principled surface, and show it",
      inputs: {
        name: new StringProperty("Material").setDescription("Name of the new material; a number is added when it's taken"),
      },
    };
  }

  exec(ctx: AppToolContext) {
    const doc = ctx.document;
    const mat = doc.addMaterial(doc.uniqueMaterialName(this.inputs.name.getValue()));
    doc.activeMaterialId = mat.id;
    changed(ctx);
  }
}
ToolOp.register(AddMaterialOp as unknown as AnyOp);

export class DuplicateMaterialOp extends MaterialTargetOp {
  static tooldef() {
    return {
      uiname: "Duplicate Material",
      toolpath: "material.duplicate",
      description: "Add a copy of a material and show it. Shapes keep using the original",
      inputs: {
        id: new IntProperty(-1).setDescription("ID of the material to copy (-1 copies the active material)"),
      },
    };
  }

  async exec(ctx: AppToolContext) {
    const doc = ctx.document;
    const mat = await doc.duplicateMaterial(this.target(ctx));
    doc.activeMaterialId = mat.id;
    changed(ctx);
  }
}
ToolOp.register(DuplicateMaterialOp as unknown as AnyOp);

export class RemoveMaterialOp extends MaterialTargetOp {
  static tooldef() {
    return {
      uiname: "Remove Material",
      toolpath: "material.remove",
      description: "Remove a material. Shapes using it fall back to the first material",
      inputs: {
        id: new IntProperty(-1).setDescription("ID of the material to remove (-1 removes the active material)"),
      },
    };
  }

  static override canRun(ctx: AppToolContext): CanRunResult {
    return ctx.document.materials.length > 1 ? true : { reason: "A file needs at least one material" };
  }

  exec(ctx: AppToolContext) {
    ctx.document.removeMaterial(this.target(ctx));
    changed(ctx);
  }
}
ToolOp.register(RemoveMaterialOp as unknown as AnyOp);
