import { nstructjs, nodegraph, type DataAPI, type DataStruct, type StructReader } from "../../pathux_core.js";
import { structMember } from "../api_util.js";

/** What to call each material in lists: its name, with its id when the name isn't unique. */
export function materialLabels(materials: readonly { id: number; name: string }[]): Map<number, string> {
  const uses = new Map<string, number>();
  for (const m of materials) {
    uses.set(m.name, (uses.get(m.name) ?? 0) + 1);
  }
  return new Map(materials.map((m) => [m.id, uses.get(m.name) === 1 && m.name.trim() !== "" ? m.name : `${m.name} (${m.id})`.trim()]));
}

/**
 * A material: a name plus a shader graph. Materials are addressed by `id` everywhere
 * (datapaths, editors, undo graph paths), never by array index, so deleting one can't
 * shift references to the others.
 */
export class Material {
  id = 0;
  name = "Material";
  graph = new nodegraph.Graph();

  constructor(id = 0, name = "Material") {
    this.id = id;
    this.name = name;
  }

  static STRUCT = nstructjs.inlineRegister(
    this,
    `
implicit.Material {
  id    : int;
  name  : string;
  graph : pathux.Graph;
}`,
  );

  loadSTRUCT(reader: StructReader<this>) {
    reader(this);
  }

  static defineAPI(api: DataAPI): DataStruct {
    const st = api.mapStruct(Material, true);
    st.int("id", "id", "ID", "Stable identifier of this material").readOnly();
    st.string("name", "name", "Name", "Display name of the material");
    structMember(st, "graph", "graph", "Shader Graph", nodegraph.defineGraphAPI(api), "The node graph that shades this material");
    return st;
  }
}
