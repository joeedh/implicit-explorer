import { describe, expect, it } from "vitest";
import { nodegraph } from "../src/pathux_core.js";
import { Document } from "../src/core/document/document.js";
import { materialLabels } from "../src/core/document/material.js";
import { GraphFamily } from "../src/core/document/families.js";
import { readFile, writeFile } from "../src/core/file/file_format.js";
import { compileDocument, SIZE_LIMIT } from "../src/graph/codegen/index.js";
import {
  ImpOutput,
  ImpSetMaterial,
  ImpSphere,
  MathOp,
  NoiseKind,
  ShdColor,
  ShdEmission,
  ShdExpr,
  ShdMixSurface,
  ShdOutput,
  ShdPrincipled,
  TexNoise,
} from "../src/graph/nodes/index.js";
import { add, emptyDoc, errors, golden, link, params } from "./helpers.js";

type Node = nodegraph.Node;
type Graph = nodegraph.Graph;

function find<T extends Node>(g: Graph, cls: new () => T): T {
  const n = g.nodes.find((x) => x instanceof cls);
  if (n === undefined) {
    throw new Error(`no ${cls.name}`);
  }
  return n as T;
}

/** A document with one material whose graph is empty but for its output. */
function shaderDoc() {
  const doc = emptyDoc();
  const g = doc.materials[0].graph;
  for (const n of [...g.nodes]) {
    if (!(n instanceof ShdOutput)) {
      g.remove(n);
    }
  }
  return { doc, g, out: find(g, ShdOutput) };
}

function general(doc: Document, warning: boolean): string[] {
  return compileDocument(doc)
    .messages.filter((m) => m.node === undefined && m.warning === warning)
    .map((m) => m.message);
}

describe("shader nodes", () => {
  it("compiles every shader node to the golden module", () => {
    const { doc, g, out } = shaderDoc();
    const color = add(g, new ShdColor());
    const grad = add(g, new TexNoise());
    const val = add(g, new TexNoise());
    val.props.kind.setValue(NoiseKind.VALUE);
    const surf = add(g, new ShdPrincipled());
    const em = add(g, new ShdEmission());
    const mix = add(g, new ShdMixSurface());
    link(g, color, "color", surf, "baseColor");
    link(g, grad, "value", surf, "roughness");
    // the golden then has the path kernel's random walk compiled in
    surf.inputs.subsurface.defaultProp.setValue(0.5);
    link(g, val, "value", mix, "factor");
    link(g, surf, "surface", mix, "a");
    link(g, em, "surface", mix, "b");
    link(g, mix, "surface", out, "surface");
    const scene = compileDocument(doc);
    expect(errors(scene)).toEqual([]);
    golden("shader_nodes", scene.wgsl);
  });

  it("recompiles for the noise kind but not for values", () => {
    const { doc, g, out } = shaderDoc();
    const noise = add(g, new TexNoise());
    const color = add(g, new ShdColor());
    const surf = add(g, new ShdPrincipled());
    link(g, noise, "value", surf, "roughness");
    link(g, color, "color", surf, "baseColor");
    link(g, surf, "surface", out, "surface");
    const h = compileDocument(doc).hash;
    noise.inputs.scale.defaultProp.setValue(9);
    noise.inputs.detail.defaultProp.setValue(6);
    surf.inputs.emissionStrength.defaultProp.setValue(20);
    color.props.value.setValue([0.1, 0.2, 0.3] as never);
    const scene = compileDocument(doc);
    expect(scene.hash).toBe(h);
    const slot = scene.slots.find((s) => s.node === color)!;
    const p = params(scene);
    expect([...p.slice(slot.offset * 4, slot.offset * 4 + 3)].map((x) => +x.toFixed(3))).toEqual([0.1, 0.2, 0.3]);
    noise.props.kind.setValue(NoiseKind.VALUE);
    expect(compileDocument(doc).hash).not.toBe(h);
  });

  it("compiles in subsurface scattering only for a surface that has it", () => {
    const { doc, g, out } = shaderDoc();
    const surf = add(g, new ShdPrincipled());
    link(g, surf, "surface", out, "surface");
    const off = compileDocument(doc);
    expect(off.subsurface).toBe(false);
    expect(off.wgsl).toContain("const SUBSURFACE = false;");
    surf.inputs.subsurface.defaultProp.setValue(0.4);
    const on = compileDocument(doc);
    expect(on.subsurface).toBe(true);
    expect(on.wgsl).toContain("const SUBSURFACE = true;");
    // past 0 the value is a live parameter again
    surf.inputs.subsurface.defaultProp.setValue(0.9);
    expect(compileDocument(doc).hash).toBe(on.hash);
    surf.inputs.subsurface.defaultProp.setValue(0);
    expect(compileDocument(doc).hash).toBe(off.hash);
    link(g, add(g, new TexNoise()), "value", surf, "subsurface");
    expect(compileDocument(doc).subsurface).toBe(true);
  });

  it("adds a helper once, and only when a node uses it", () => {
    const { doc, g, out } = shaderDoc();
    const surf = add(g, new ShdPrincipled());
    link(g, surf, "surface", out, "surface");
    expect(compileDocument(doc).wgsl).not.toContain("noise_hash");
    for (const key of ["roughness", "metallic", "specular"]) {
      link(g, add(g, new TexNoise()), "value", surf, key);
    }
    const wgsl = compileDocument(doc).wgsl;
    expect(wgsl.split("fn noise_hash(").length).toBe(2);
    expect(wgsl.split("fn noise_gradient(").length).toBe(2);
    expect(wgsl).not.toContain("fn noise_value(");
  });

  it("maps lines to nodes when helpers are present", () => {
    const { doc, g, out } = shaderDoc();
    const noise = add(g, new TexNoise());
    const surf = add(g, new ShdPrincipled());
    link(g, noise, "value", surf, "roughness");
    link(g, surf, "surface", out, "surface");
    const scene = compileDocument(doc);
    const line = scene.wgsl.split("\n").findIndex((l) => l.includes("= clamp(noise_gradient(")) + 1;
    expect(scene.lineNodes[line]).toBe(noise);
  });

  it("hides the editors that do nothing: outputs, and noise's vector", async () => {
    const doc = Document.create();
    const g = doc.materials[0].graph;
    add(g, new MathOp());
    add(g, new TexNoise());
    const loaded = readFile(writeFile({ document: doc })).document!;
    for (const d of [doc, loaded]) {
      const noise = find(d.materials[0].graph, TexNoise);
      const math = find(d.materials[0].graph, MathOp);
      expect(noise.inputs.vector.defaultIsEditable).toBe(false);
      expect(noise.inputs.scale.defaultIsEditable).toBe(true);
      expect(noise.outputs.value.defaultIsEditable).toBe(false);
      expect(math.outputs.value.defaultIsEditable).toBe(false);
      expect(math.inputs.a.defaultIsEditable).toBe(true);
    }
  });

  it("samples unlinked noise at the local position, inside groups too", async () => {
    const { doc, g, out } = shaderDoc();
    const expr = add(g, new ShdExpr());
    expr.applySpec([], "vec3");
    const noise = add(g, new TexNoise());
    const surf = add(g, new ShdPrincipled());
    link(g, noise, "value", surf, "roughness");
    link(g, surf, "surface", out, "surface");
    const local = "noise_gradient(si.Plocal *";
    expect(compileDocument(doc).wgsl).toContain(local);

    link(g, expr, "result", noise, "vector");
    expect(compileDocument(doc).wgsl).not.toContain(local);

    // grouped, the link becomes a boundary input; unlinking that leaves its default
    const made = nodegraph.createGroup(g, [noise.id], "shader_group_1");
    doc.groups.save("shader_group_1", GraphFamily.SHADER, made.def);
    expect(compileDocument(doc).wgsl).not.toContain(local);
    const [key] = Object.keys(made.node.inputs).filter((k) => made.node.inputs[k].edges.length > 0);
    g.disconnect(made.node.inputs[key].edges[0], made.node.inputs[key]);
    expect(compileDocument(doc).wgsl).toContain(local);

    const loaded = readFile(writeFile({ document: doc })).document!;
    await loaded.resolveGroups();
    expect(compileDocument(loaded).wgsl).toContain(local);
  });

  it("loads a Principled saved before specular and emission strength existed", () => {
    const doc = Document.create();
    const surf = find(doc.materials[0].graph, ShdPrincipled);
    surf.inputs.roughness.defaultProp.setValue(0.11);
    const inputs = surf.inputs as Record<string, unknown>;
    delete inputs.specular;
    delete inputs.emissionStrength;
    const loaded = readFile(writeFile({ document: doc })).document!;
    const s2 = find(loaded.materials[0].graph, ShdPrincipled);
    expect(s2.inputs.specular.defaultProp.getValue()).toBe(0.5);
    expect(s2.inputs.emissionStrength.defaultProp.getValue()).toBe(1);
    expect(s2.inputs.roughness.defaultProp.getValue()).toBeCloseTo(0.11);
    expect(s2.inputs.specular.defaultProp.description).not.toBe("");
    expect(errors(compileDocument(loaded))).toEqual([]);
  });
});

describe("materials", () => {
  it("warns when Set Material names a material that's gone", () => {
    const doc = emptyDoc();
    const g = doc.implicitGraph;
    const set = add(g, new ImpSetMaterial());
    link(g, add(g, new ImpSphere()), "shape", set, "shape");
    link(g, set, "shape", add(g, new ImpOutput()), "shape");
    const warnings = () => compileDocument(doc).messages.filter((m) => m.node === set).map((m) => m.message);
    expect(warnings()).toEqual([]);
    const b = doc.addMaterial("B");
    set.props.material.setValue(b.id);
    expect(warnings()).toEqual([]);
    const h = compileDocument(doc).hash;
    set.props.material.setValue(7);
    expect(warnings()).toEqual(["There is no material with id 7; the first material is used instead"]);
    expect(compileDocument(doc).hash).toBe(h);
    set.props.material.setValue(0);
    expect(warnings()).toEqual([]);
  });

  it("drops only the materials that are too large, and says which", () => {
    const { doc, g, out } = shaderDoc();
    const surf = add(g, new ShdPrincipled());
    link(g, surf, "surface", out, "surface");
    let prev: Node | undefined;
    for (let i = 0; i < Math.ceil(SIZE_LIMIT / 16); i++) {
      const noise = add(g, new TexNoise());
      const sum = add(g, new MathOp());
      link(g, noise, "value", sum, "a");
      if (prev !== undefined) {
        link(g, prev, "value", sum, "b");
      }
      prev = sum;
    }
    link(g, prev!, "value", surf, "roughness");
    const small = doc.addMaterial("Small");
    const scene = compileDocument(doc);
    expect(scene.materialSize).toBeGreaterThan(SIZE_LIMIT);
    expect(scene.refused).toBe(false);
    expect(errors(scene).length).toBe(2);
    expect(scene.messages.find((m) => m.node === out)?.message).toContain("too large to compile");
    expect(general(doc, false)[0]).toContain('The material "Default" is too large');
    const body = (id: number) => scene.wgsl.split(`fn material_${id}(`)[1].split("\n}")[0];
    expect(body(1)).toContain("return surface_default(si.N);");
    expect(body(small.id)).toContain("Surface(clamp(");
  });

  it("counts noise toward the size warning", () => {
    const { doc, g, out } = shaderDoc();
    const surf = add(g, new ShdPrincipled());
    link(g, surf, "surface", out, "surface");
    const before = compileDocument(doc).materialSize;
    link(g, add(g, new TexNoise()), "value", surf, "roughness");
    expect(compileDocument(doc).materialSize).toBe(before + 16);
  });

  it("labels materials by name, with the id when the name isn't unique", () => {
    const labels = (...names: string[]) => [...materialLabels(names.map((name, i) => ({ id: i + 1, name }))).values()];
    expect(labels("A", "B")).toEqual(["A", "B"]);
    expect(labels("A", "A")).toEqual(["A (1)", "A (2)"]);
    expect(labels("", "B")).toEqual(["(1)", "B"]);
  });

  it("names new materials uniquely", () => {
    const doc = Document.create();
    expect(doc.uniqueMaterialName("Default")).toBe("Default 2");
    doc.addMaterial("Default 2");
    expect(doc.uniqueMaterialName("Default")).toBe("Default 3");
    expect(doc.uniqueMaterialName("Default 2")).toBe("Default 3");
    expect(doc.uniqueMaterialName("Gold")).toBe("Gold");
  });

  it("duplicates a material with a group inside, independent of the original", async () => {
    const doc = Document.create();
    const g = doc.materials[0].graph;
    const surf = find(g, ShdPrincipled);
    const made = nodegraph.createGroup(g, [surf.id], "shader_group_1");
    doc.groups.save("shader_group_1", GraphFamily.SHADER, made.def);
    const inner = (m: Graph) => find((m.nodes.find((n) => n instanceof nodegraph.GroupNode) as nodegraph.GroupNode).subgraph, ShdPrincipled);
    inner(g).inputs.roughness.defaultProp.setValue(0.9);

    const copy = await doc.duplicateMaterial(1);
    expect(copy.id).toBe(2);
    expect(copy.name).toBe("Default 2");
    expect(doc.materials.map((m) => m.id)).toEqual([1, 2]);
    expect(inner(copy.graph).inputs.roughness.defaultProp.getValue()).toBeCloseTo(0.9);
    const group = copy.graph.nodes.find((n) => n instanceof nodegraph.GroupNode) as nodegraph.GroupNode;
    expect(group.definition).toBe(made.def);
    expect(compileDocument(doc).messages).toEqual(compileDocument(doc).messages.filter((m) => m.warning && m.node !== group));

    inner(copy.graph).inputs.roughness.defaultProp.setValue(0.2);
    expect(inner(g).inputs.roughness.defaultProp.getValue()).toBeCloseTo(0.9);

    await expect(doc.duplicateMaterial(99)).rejects.toThrow("no material");
    expect(doc.nextMaterialId).toBe(3);
  });

  it("makes the next material active when the active one is removed", () => {
    const doc = Document.create();
    doc.addMaterial("B");
    doc.addMaterial("C");
    doc.activeMaterialId = 2;
    doc.removeMaterial(2);
    expect(doc.activeMaterialId).toBe(3);
    doc.removeMaterial(3);
    expect(doc.activeMaterialId).toBe(1);
  });
});
