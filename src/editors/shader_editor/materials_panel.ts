import type { Button, Container, ListBox, ListBoxChangeEvent } from "../../pathux.js";
import { AddMaterialOp, DuplicateMaterialOp, RemoveMaterialOp } from "../../core/ops/material_ops.js";
import type { AppToolContext } from "../../core/context.js";
import type { Document } from "../../core/document/document.js";
import { materialLabels } from "../../core/document/material.js";

/** Changes when the list of materials, their names or the active one changes. */
export function materialsKey(doc: Document): string {
  return JSON.stringify([doc.activeMaterialId, doc.materials.map((m) => [m.id, m.name])]);
}

/** Shows another material in every shader editor. Not an undo step. */
export function selectMaterial(id: number) {
  const doc = window._appstate.document;
  if (doc.getMaterial(id) !== undefined && doc.activeMaterialId !== id) {
    doc.activeMaterialId = id;
    window._appstate.api.notifyChange("document.activeMaterialId");
  }
}

type AnyTool = Parameters<AppToolContext["toolstack"]["execTool"]>[1];

export function runMaterialTool(c: Container, op: AddMaterialOp | DuplicateMaterialOp | RemoveMaterialOp) {
  const ctx = c.ctx as unknown as AppToolContext;
  void ctx.toolstack.execTool(ctx, op as unknown as AnyTool);
}

/**
 * The shader editor's Materials panel. The list box is filled by hand rather than bound to
 * the data API: a bound one deselects while it refills, and would write that back.
 */
export class MaterialsPanel {
  private readonly list: ListBox;
  private readonly nameBox: Container;
  private readonly removeButton: Button;
  private key = "";
  private namedId = -1;
  /** True while refilling, when the list's change events aren't the user's. */
  private filling = false;

  constructor(private readonly container: Container) {
    this.list = container.listbox() as unknown as ListBox;
    this.list.description = "The materials in this file. Click one to show its shader graph";
    this.list.style.width = "100%";
    this.list.style.height = "96px";
    this.list.addEventListener("change", (e) => {
      const id = (e as unknown as ListBoxChangeEvent).selection.id;
      if (!this.filling && typeof id === "number") {
        selectMaterial(id);
      }
    });

    const row = container.row();
    const add = row.button("New", () => runMaterialTool(container, new AddMaterialOp()));
    add.description = "Add a material with a principled surface";
    const dup = row.button("Duplicate", () => runMaterialTool(container, new DuplicateMaterialOp()));
    dup.description = "Add a copy of the selected material. Shapes keep using the original";
    this.removeButton = row.button("Remove", () => runMaterialTool(container, new RemoveMaterialOp())) as Button;

    this.nameBox = container.col() as unknown as Container;
    this.nameBox.useDataPathUndo = true;
  }

  /** Called from the editor's update; does nothing unless the materials changed. */
  update(doc: Document) {
    const key = materialsKey(doc);
    if (key === this.key) {
      return;
    }
    this.key = key;

    this.filling = true;
    try {
      this.list.clear();
      for (const [id, label] of materialLabels(doc.materials)) {
        this.list.addItem(label, id);
      }
      if (doc.getMaterial(doc.activeMaterialId) !== undefined) {
        this.list.setActive(doc.activeMaterialId);
      }
    } finally {
      this.filling = false;
    }

    const last = doc.materials.length <= 1;
    this.removeButton.disabled = last;
    this.removeButton.description = last
      ? "A file needs at least one material"
      : "Remove the selected material. Shapes using it fall back to the first material";

    // by id, so undoing a rename finds this material whichever one is active by then
    if (this.namedId !== doc.activeMaterialId) {
      this.namedId = doc.activeMaterialId;
      this.nameBox.clear();
      if (doc.getMaterial(this.namedId) !== undefined) {
        this.nameBox.prop(`document.materials[${this.namedId}].name`);
      }
    }
  }
}
