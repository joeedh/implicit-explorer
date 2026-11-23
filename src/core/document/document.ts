import { nstructjs, nodegraph, type DataAPI, type DataStruct, type StructReader } from "../../pathux_core.js";
import { structMember } from "../api_util.js";
import { GraphFamily } from "./families.js";
import { GroupStore } from "./groups.js";
import { Material } from "./material.js";
import { RenderSettings } from "./render_settings.js";
import { populateImplicitGraph, populateMaterialGraph } from "../../graph/defaults.js";

/**
 * Root of the user's data: the implicit-function graph, materials (each with a shader
 * graph), saved node groups and render settings. Everything here is saved in the file's
 * DOCM block and captured by snapshot undo; editor view state (cameras, pan/zoom) is not.
 */
export class Document {
  implicitGraph = new nodegraph.Graph();
  materials: Material[] = [];
  groups = new GroupStore();
  renderSettings = new RenderSettings();
  nextMaterialId = 1;
  activeMaterialId = 0;

  static STRUCT = nstructjs.inlineRegister(
    this,
    `
implicit.Document {
  implicitGraph    : pathux.Graph;
  materials        : array(implicit.Material);
  groups           : implicit.GroupStore;
  renderSettings   : implicit.RenderSettings;
  nextMaterialId   : int;
  activeMaterialId : int;
}`,
  );

  /** A new document: a sphere in the implicit graph, and one default material. */
  static create(): Document {
    const doc = new Document();
    populateImplicitGraph(doc.implicitGraph);
    doc.addMaterial("Default");
    doc.wireGraphs();
    return doc;
  }

  loadSTRUCT(reader: StructReader<this>) {
    reader(this);
    this.wireGraphs();
  }

  /** (Re)connect every root graph's group-store seams; they are functions and aren't saved. */
  wireGraphs() {
    this.groups.wire(this.implicitGraph, GraphFamily.IMPLICIT);
    for (const mat of this.materials) {
      this.groups.wire(mat.graph, GraphFamily.SHADER);
    }
  }

  *rootGraphs(): Iterable<[nodegraph.Graph, GraphFamily]> {
    yield [this.implicitGraph, GraphFamily.IMPLICIT];
    for (const mat of this.materials) {
      yield [mat.graph, GraphFamily.SHADER];
    }
  }

  /** Bind every group instance to its definition. Call after load and after a snapshot restore. */
  async resolveGroups() {
    await Promise.all([...this.rootGraphs()].map(([g]) => g.resolveGroups()));
  }

  addMaterial(name: string): Material {
    const mat = new Material(this.nextMaterialId++, name);
    populateMaterialGraph(mat.graph);
    this.groups.wire(mat.graph, GraphFamily.SHADER);
    this.materials.push(mat);
    if (this.materials.length === 1) {
      this.activeMaterialId = mat.id;
    }
    return mat;
  }

  /**
   * Adds a copy of a material under a new id. The copy is complete, its groups resolved,
   * before it joins the list, so a failure leaves the document as it was.
   */
  async duplicateMaterial(id: number): Promise<Material> {
    const src = this.getMaterial(id);
    if (src === undefined) {
      throw new Error(`There is no material with id ${id}`);
    }
    const graph = nstructjs.readJSON(nstructjs.writeJSON(src.graph), nodegraph.Graph) as nodegraph.Graph;
    this.groups.wire(graph, GraphFamily.SHADER);
    await graph.resolveGroups();

    const mat = new Material(this.nextMaterialId, this.uniqueMaterialName(src.name));
    mat.graph = graph;
    this.nextMaterialId++;
    this.materials.splice(this.materials.indexOf(src) + 1, 0, mat);
    return mat;
  }

  /** `name`, or `name 2` and so on when that's taken. A number already on the end counts up. */
  uniqueMaterialName(name: string): string {
    const taken = new Set(this.materials.map((m) => m.name));
    if (!taken.has(name)) {
      return name;
    }
    const base = name.replace(/ \d+$/, "");
    let n = 2;
    while (taken.has(`${base} ${n}`)) {
      n++;
    }
    return `${base} ${n}`;
  }

  getMaterial(id: number): Material | undefined {
    return this.materials.find((m) => m.id === id);
  }

  removeMaterial(id: number): boolean {
    const i = this.materials.findIndex((m) => m.id === id);
    if (i < 0) {
      return false;
    }
    this.materials.splice(i, 1);
    if (this.activeMaterialId === id) {
      this.activeMaterialId = this.materials[Math.min(i, this.materials.length - 1)]?.id ?? 0;
    }
    return true;
  }

  get activeMaterial(): Material | undefined {
    return this.getMaterial(this.activeMaterialId);
  }

  static defineAPI(api: DataAPI): DataStruct {
    const st = api.mapStruct(Document, true);
    const matStruct = Material.defineAPI(api);

    st.list<Material[], number, Material>("materials", "materials", {
      getStruct: () => matStruct,
      get: (_api, list, key) => list.find((m) => m.id === key)!,
      getKey: (_api, _list, obj) => obj.id,
      getLength: (_api, list) => list.length,
      getIter: (_api, list) => list,
    }).description("Materials in this file, keyed by material id");

    st.int("activeMaterialId", "activeMaterialId", "Active Material", "ID of the material shown in shader editors by default");
    structMember(st, "implicitGraph", "implicitGraph", "Implicit Graph", nodegraph.defineGraphAPI(api),
      "The node graph that builds the shape");
    structMember(st, "activeMaterial", "activeMaterial", "Active Material", matStruct,
      "The material shown in shader editors by default");
    structMember(st, "renderSettings", "renderSettings", "Render Settings", RenderSettings.defineAPI(api),
      "Render settings saved with this file");
    return st;
  }
}
