import { nstructjs, nodegraph, type StructReader } from "../../pathux_core.js";
import { GraphFamily } from "./families.js";

/**
 * One saved group definition. GroupDef carries no ref of its own, so the entry keeps
 * the ref (and the family, so a shader group can't be instanced in the implicit graph).
 */
export class GroupEntry {
  ref = "";
  family: string = GraphFamily.IMPLICIT;
  def: nodegraph.GroupDef;

  constructor(ref = "", family: GraphFamily = GraphFamily.IMPLICIT, def?: nodegraph.GroupDef) {
    this.ref = ref;
    this.family = family;
    this.def = def ?? new nodegraph.GroupDef();
  }

  static STRUCT = nstructjs.inlineRegister(
    this,
    `
implicit.GroupEntry {
  ref    : string;
  family : string;
  def    : graph.GroupDef;
}`,
  );

  loadSTRUCT(reader: StructReader<this>) {
    reader(this);
  }
}

/**
 * The document's group definitions, shared by every graph in the file. Graphs reach it
 * through path.ux's three store seams, which are functions and so are not saved: they
 * must be wired again after every load, and for every graph created at runtime.
 */
export class GroupStore {
  entries: GroupEntry[] = [];

  static STRUCT = nstructjs.inlineRegister(
    this,
    `
implicit.GroupStore {
  entries : array(implicit.GroupEntry);
}`,
  );

  loadSTRUCT(reader: StructReader<this>) {
    reader(this);
  }

  find(ref: string, family?: GraphFamily): GroupEntry | undefined {
    return this.entries.find((e) => e.ref === ref && (family === undefined || e.family === family));
  }

  save(ref: string, family: GraphFamily, def: nodegraph.GroupDef) {
    const existing = this.entries.find((e) => e.ref === ref);
    if (existing && existing.family !== family) {
      throw new Error(`group "${ref}" belongs to the ${existing.family} family, not ${family}`);
    }
    if (existing) {
      existing.def = def;
    } else {
      this.entries.push(new GroupEntry(ref, family, def));
    }
  }

  newRef(family: GraphFamily): string {
    for (let i = 1; ; i++) {
      const ref = `${family}_group_${i}`;
      if (!this.entries.some((e) => e.ref === ref)) {
        return ref;
      }
    }
  }

  /** Point a root graph's store seams at this store, restricted to one family. */
  wire(graph: nodegraph.Graph, family: GraphFamily): nodegraph.Graph {
    graph.groupLoader = async (ref) => this.find(ref, family)?.def;
    graph.groupSaver = async (ref, def) => this.save(ref, family, def);
    graph.newGroupRef = () => this.newRef(family);
    return graph;
  }
}
