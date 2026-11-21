import { nstructjs } from "../../pathux_core.js";
import { MissingNode, MissingSocket } from "../../graph/missing.js";

/** The parts of an nstructjs schema the hook reads. */
interface Schema {
  name: string;
  id: number;
  fields: { name: string; type: unknown; get?: string }[];
}

interface StructApi {
  manager: {
    onUnknownClass?: (clsname: string, schema: Schema) => unknown;
    get_struct(name: string): Schema;
  };
  STRUCT: { fmt_struct(stt: Schema, internalOnly?: boolean, noHelperJs?: boolean): string };
}

const ns = nstructjs as unknown as StructApi;

/** Classes synthesized for missing structs, so tests can drop them again. */
const synthesized = new Map<string, unknown>();

/**
 * A placeholder for a struct whose class this build doesn't have (a removed node type,
 * say). nstructjs fills it with the file's fields, and it saves back under the original name.
 */
export class UnknownStruct {
  static missingName = "";
  [field: string]: unknown;

  loadSTRUCT(reader: (obj: unknown) => void) {
    reader(this);
  }
}

function fieldNames(stt: Schema): Set<string> {
  return new Set(stt.fields.map((f) => f.name));
}

/**
 * The struct script for a placeholder: the fields the file has beyond the base class's.
 * inlineRegister merges in the base's own fields, getters included, which a file's
 * scripts don't carry.
 */
function placeholderScript(name: string, base: Schema | undefined, file: Schema): string {
  const own = base !== undefined ? fieldNames(base) : new Set<string>();
  const extra: Schema = { name, id: -1, fields: file.fields.filter((f) => !own.has(f.name)) };
  return `${name} {
${ns.STRUCT.fmt_struct(extra, true, true)}}
`;
}

function synthesize(clsname: string, schema: Schema): unknown {
  const fields = fieldNames(schema);
  let cls: { missingName: string };
  let base: Schema | undefined;

  if (["inputs", "outputs", "props", "pos"].every((f) => fields.has(f))) {
    cls = class extends MissingNode {};
    base = ns.manager.get_struct("implicit.MissingNode");
  } else if (["defaultProp", "dir", "multiSocket"].every((f) => fields.has(f))) {
    cls = class extends MissingSocket {};
    base = ns.manager.get_struct("implicit.MissingSocket");
  } else {
    cls = class extends UnknownStruct {};
  }
  cls.missingName = clsname;
  nstructjs.inlineRegister(cls, placeholderScript(clsname, base, schema));
  synthesized.set(clsname, cls);
  return cls;
}

let installed = false;

/**
 * Lets files that use removed classes load. The placeholder class is registered globally
 * under the missing name, so snapshots, saves and JSON copies of the loaded document all
 * find its struct; resolving it only in the file's private schema would make them throw.
 */
export function installUnknownClassHandler() {
  if (installed) {
    return;
  }
  installed = true;

  ns.manager.onUnknownClass = (clsname, schema) => {
    const known = synthesized.get(clsname);
    if (known !== undefined) {
      return known;
    }
    console.warn(`File uses a class this build doesn't have, "${clsname}"; keeping its data`);
    return synthesize(clsname, schema);
  };
}

/** Struct names currently standing in for missing classes. */
export function missingClassNames(): string[] {
  return [...synthesized.keys()];
}

/** Unregisters every placeholder class; for tests that restore the real class afterwards. */
export function forgetMissingClasses() {
  for (const cls of synthesized.values()) {
    nstructjs.unregister(cls as never);
  }
  synthesized.clear();
}
