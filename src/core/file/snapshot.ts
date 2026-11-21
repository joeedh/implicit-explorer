import { nstructjs } from "../../pathux_core.js";
import { Document } from "../document/document.js";

/**
 * In-memory Document snapshots for undo. Same session, same classes, so no embedded
 * schema is needed (unlike files).
 */
export function snapshotDocument(doc: Document): Uint8Array {
  const data: number[] = [];
  nstructjs.writeObject(data, doc);
  return new Uint8Array(data);
}

export function restoreDocument(bytes: Uint8Array): Document {
  const view = new DataView(bytes.slice().buffer);
  return nstructjs.readObject(view, Document) as Document;
}
