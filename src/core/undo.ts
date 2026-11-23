import { ToolOp, type PropertySlots } from "../pathux_core.js";
import { restoreDocument, snapshotDocument } from "./file/snapshot.js";
import type { AppToolContext } from "./context.js";

/**
 * Base class for tools that edit the Document. undoPre snapshots the whole Document and
 * undo restores it; tools with cheaper exact undo (graph ops, DataPathSetOp) keep their
 * own. Camera and other view tools should set UndoFlags.NO_UNDO instead.
 */
export class DocumentToolOp<
  Inputs extends PropertySlots = {},
  Outputs extends PropertySlots = {},
> extends ToolOp<Inputs, Outputs, AppToolContext> {
  private snapshot: Uint8Array | undefined;

  undoPre(ctx: AppToolContext) {
    this.snapshot = snapshotDocument(ctx.state.document);
  }

  calcUndoMem() {
    return this.snapshot?.byteLength ?? 0;
  }

  async undo(ctx: AppToolContext) {
    if (this.snapshot) {
      await ctx.state.replaceDocument(restoreDocument(this.snapshot));
    }
  }
}
