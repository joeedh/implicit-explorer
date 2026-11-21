import { nstructjs, type StructReader } from "../../pathux_core.js";

/**
 * Stand-in for a struct whose class this build no longer has (a removed node type, say).
 * nstructjs fills it with the file's fields under their original names, and writes it
 * back under the original struct name, so the data survives a load/save round trip.
 */
export class UnknownStruct {
  _origClsname = "";
  [field: string]: unknown;

  loadSTRUCT(reader: StructReader<this>) {
    reader(this);
  }
}

let installed = false;

export function installUnknownClassHandler() {
  if (installed) {
    return;
  }
  installed = true;

  const manager = nstructjs.manager as unknown as {
    onUnknownClass?: (clsname: string, schema: unknown) => unknown;
    onSerializeUnknown?: (obj: unknown) => string | undefined;
  };
  manager.onUnknownClass = (clsname) => {
    console.warn(`File references unknown struct "${clsname}"; keeping its data as a placeholder`);
    return UnknownStruct;
  };
  manager.onSerializeUnknown = (obj) => (obj instanceof UnknownStruct ? obj._origClsname : undefined);
}
