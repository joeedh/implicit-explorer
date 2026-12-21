import { nstructjs, nodegraph, type ToolProperty } from "../pathux_core.js";
import type { Document } from "../core/document/document.js";
import { GraphFamily } from "../core/document/families.js";
import type { GroupEntry } from "../core/document/groups.js";
import type { WireType } from "../graph/sockets.js";
import type { Range } from "./messages.js";
import { paramSpec, propType, titleOf } from "./names.js";
import type { FilledSetting, GroupFunction, GroupParam, StoredGroup } from "./values.js";

/*
 * Groups made in the app, used in a scene: what their parameters are called, and how they get into
 * the scene's document with the groups and materials they need.
 */

/** A file that the app saved. */
export interface StoredFile {
  path: string;
  document: Document;
}

/** "capMaterial" for "Cap material"; undefined when a label has letters that names can't have. */
function argumentName(label: string): string | undefined {
  const words = label.match(/\w+/g);
  if (words === null || /[^\x20-\x7e]/.test(label)) {
    return undefined;
  }
  const joined = words.map((w, i) => (i === 0 ? w[0].toLowerCase() : w[0].toUpperCase()) + w.slice(1)).join("");
  return /^[A-Za-z_]/.test(joined) && !(joined in {}) ? joined : `_${joined}`;
}

/** The function for a stored group. Its arguments are the group's inputs, and then the settings it exposes. */
export function storedGroup({ path, document }: StoredFile, { ref, family, def }: GroupEntry, name: string, range: Range): GroupFunction {
  const params: GroupParam[] = [];
  const extra = { value: undefined, uses: [] };
  for (const [key, socket] of Object.entries(def.inputs)) {
    const spec = paramSpec(key, true, socket.type as WireType, socket.defaultProp as ToolProperty, !socket.defaultIsEditable);
    params.push({ ...spec, ...extra, description: spec.description || `${titleOf(key)} of the group` });
  }

  const filled: FilledSetting[] = [];
  const unique = (wanted: string) => {
    let key = wanted;
    for (let i = 2; params.some((p) => p.key === key); i++) {
      key = `${wanted}_${i}`;
    }
    return key;
  };
  for (const row of def.exposed) {
    const node = def.subgraph.nodeIdMap.get(row.nodeId);
    const keys = node === undefined || node instanceof nodegraph.GroupNode ? [] : row.kind === "prop" ? [String(row.propKey)] : Object.keys(node.props);
    for (const propKey of keys) {
      const prop = node!.props[propKey] as ToolProperty | undefined;
      if (prop === undefined) {
        continue;
      }
      const spec = paramSpec(propKey, false, propType(propKey, prop), prop, false);
      const label = row.kind === "prop" ? row.label : undefined;
      // the group has a value for it already, so it never has to be given
      const param: GroupParam = { ...spec, ...extra, key: unique((label !== undefined ? argumentName(label) : undefined) ?? propKey), uiName: label ?? spec.uiName, required: false, uses: [] };
      const use = { kind: "setting" as const, param, fn: { name, description: "", params: [], outputs: [] }, spec };
      param.uses.push(use);
      params.push(param);
      filled.push({ ...use, nodeId: row.nodeId });
    }
  }
  const outputs = Object.entries(def.outputs).map(([key, s]) => ({ key, type: s.type as WireType, description: s.defaultProp.description ?? "" }));
  const stored = { path, document, ref, filled };
  return { kind: "group", name, description: "", family: family as GraphFamily, params, outputs, results: new Map(), range, failed: false, stored };
}

function copyOf<T>(value: T, cls: new () => T): T {
  return nstructjs.readJSON(nstructjs.writeJSON(value as object), cls) as T;
}

interface CopiedGroup {
  ref: string;
  def: nodegraph.GroupDef;
}

/** Copies groups from one stored file into a scene's document. A material, or a group inside others, comes in once. */
export class GroupCopier {
  private readonly groups = new Map<string, CopiedGroup>();
  private readonly materials = new Map<number, number>();
  private added: (key: string) => void = () => {};

  constructor(
    private readonly from: Document,
    private readonly to: Document,
    /** Finds a ref that isn't in use yet, for a group inside the ones that are asked for. */
    private readonly innerRef: (name: string) => string
  ) {}

  /** Copies the group that a scene asks for, under the ref `to`. `added` is told about every node that comes in, by nodeKey. */
  copy(ref: string, to: string, added: (key: string) => void): CopiedGroup | undefined {
    this.added = added;
    return this.make(ref, to);
  }

  private inner(ref: string): CopiedGroup | undefined {
    return this.groups.get(ref) ?? (this.from.groups.find(ref) !== undefined ? this.make(ref, this.innerRef(ref)) : undefined);
  }

  private make(ref: string, to: string): CopiedGroup | undefined {
    const entry = this.from.groups.find(ref);
    if (entry === undefined) {
      return undefined;
    }
    const made = { ref: to, def: copyOf(entry.def, nodegraph.GroupDef) };
    this.groups.set(ref, made);
    this.to.groups.save(made.ref, entry.family as GraphFamily, made.def);
    this.adopt(made.def.subgraph);
    made.def.subgraph.nodes.forEach((n) => this.added(`group ${made.ref}:${n.id}`));
    return made;
  }

  /** Points the groups and materials that a copied graph names at this document's. */
  private adopt(graph: nodegraph.Graph) {
    for (const n of graph.nodes) {
      if (n instanceof nodegraph.GroupNode) {
        const { ref } = n;
        const stale = n.syncedHash !== this.from.groups.find(ref)?.def.contentHash();
        const inner = this.inner(ref);
        this.adopt(n.subgraph);
        if (inner !== undefined) {
          n.setDefinition(inner.ref, inner.def);
          if (stale) {
            n.syncToDefinition();
          }
          n.syncedHash = inner.def.contentHash();
        }
        continue;
      }
      const prop = n.props.material as ToolProperty | undefined;
      if (prop !== undefined) {
        // wasSet marks what an instance changes, which this isn't
        const { wasSet } = prop;
        prop.setValue(this.material(Number(prop.getValue())) as never);
        prop.wasSet = wasSet;
      }
    }
  }

  /** The id here of a material there. An unknown id stands for the first material, as in the app. */
  private material(id: number): number {
    const source = this.from.getMaterial(id) ?? this.from.materials[0];
    if (source === undefined) {
      return 0;
    }
    let to = this.materials.get(source.id);
    if (to === undefined) {
      const material = this.to.addMaterial(this.to.uniqueMaterialName(source.name));
      to = material.id;
      this.materials.set(source.id, to);
      material.graph = copyOf(source.graph, nodegraph.Graph);
      this.to.groups.wire(material.graph, GraphFamily.SHADER);
      this.adopt(material.graph);
      material.graph.nodes.forEach((n) => this.added(`material ${to}:${n.id}`));
    }
    return to;
  }
}

export type { StoredGroup };
