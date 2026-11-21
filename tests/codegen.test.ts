import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nodegraph } from "../src/pathux_core.js";
import { Document } from "../src/core/document/document.js";
import { GraphFamily } from "../src/core/document/families.js";
import { restoreDocument, snapshotDocument } from "../src/core/file/snapshot.js";
import { compileDocument, compileScene, readNodeProp, SIZE_LIMIT, writeParams, type CompiledScene } from "../src/graph/codegen/index.js";
import {
  ImpExpr,
  ImpOutput,
  ImpSetMaterial,
  ImpSmoothUnion,
  ImpSphere,
  ImpTransform,
  ImpUnion,
  MathValue,
  ShdExpr,
} from "../src/graph/nodes/index.js";

type Node = nodegraph.Node;
type Graph = nodegraph.Graph;

const GOLDEN_DIR = new URL("./golden/wgsl/", import.meta.url);

/** Compares against tests/golden/wgsl/<name>.wgsl; UPDATE_GOLDEN=1 rewrites it. */
function golden(name: string, text: string) {
  const file = new URL(`${name}.wgsl`, GOLDEN_DIR);
  if (process.env.UPDATE_GOLDEN === "1") {
    mkdirSync(GOLDEN_DIR, { recursive: true });
    writeFileSync(file, text);
  }
  expect(text).toBe(readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
}

/** An empty document: no default nodes in either graph. */
function emptyDoc(): Document {
  const doc = Document.create();
  for (const n of [...doc.implicitGraph.nodes]) {
    doc.implicitGraph.remove(n);
  }
  return doc;
}

function add<T extends Node>(graph: Graph, node: T, x = 0): T {
  node.pos[0] = x;
  graph.add(node);
  return node;
}

function link(graph: Graph, src: Node, srcKey: string, dst: Node, dstKey: string) {
  graph.connect(src.outputs[srcKey], dst.inputs[dstKey]);
}

function errors(scene: CompiledScene): string[] {
  return scene.messages.filter((m) => !m.warning).map((m) => m.message);
}

function params(scene: CompiledScene): Float32Array {
  const out = new Float32Array(scene.paramCount * 4);
  writeParams(scene, out);
  return out;
}

/** Sphere → Transform → Set Material → Output. */
function basicScene() {
  const doc = emptyDoc();
  const g = doc.implicitGraph;
  const sphere = add(g, new ImpSphere());
  const xf = add(g, new ImpTransform());
  const mat = add(g, new ImpSetMaterial());
  const out = add(g, new ImpOutput());
  link(g, sphere, "shape", xf, "shape");
  link(g, xf, "shape", mat, "shape");
  link(g, mat, "shape", out, "shape");
  return { doc, g, sphere, xf, mat, out };
}

describe("codegen", () => {
  it("compiles a basic scene to the golden module", () => {
    const { doc } = basicScene();
    const scene = compileDocument(doc);
    expect(errors(scene)).toEqual([]);
    golden("basic", scene.wgsl);
    expect(scene.wgsl).toContain("fn sdf_root(p: vec3f) -> SdfHit");
    expect(scene.wgsl).toContain("fn material_1(si: ShadeInput) -> Surface");
  });

  it("reads params live and maps lines back to nodes", () => {
    const { doc, sphere, xf } = basicScene();
    const scene = compileDocument(doc);
    sphere.inputs.radius.defaultProp.setValue(2.5);
    xf.inputs.translate.defaultProp.setValue([1, 2, 3]);
    const p = params(scene);
    const rslot = scene.slots.find((s) => s.node === sphere && s.key === "in:radius")!;
    expect(p[rslot.offset * 4]).toBe(2.5);
    const tslot = scene.slots.find((s) => s.node === xf && s.key === "in:translate")!;
    expect([...p.slice(tslot.offset * 4, tslot.offset * 4 + 3)]).toEqual([1, 2, 3]);

    const line = scene.wgsl.split("\n").findIndex((l) => l.includes("length(p)")) + 1;
    expect(scene.lineNodes[line]).toBe(sphere);
  });

  it("hashes code, not positions or values", () => {
    const { doc, g, sphere, out, mat } = basicScene();
    const h0 = compileDocument(doc).hash;
    sphere.pos[0] = 500;
    sphere.inputs.radius.defaultProp.setValue(3);
    add(g, new ImpSphere(), 900); // unconnected
    expect(compileDocument(doc).hash).toBe(h0);

    // Removing and re-adding a node moves it to the end of graph.nodes; the hash follows links.
    g.remove(mat);
    g.add(mat);
    link(g, mat, "shape", out, "shape");
    const xf = [...g.nodes].find((n) => n instanceof ImpTransform)!;
    link(g, xf, "shape", mat, "shape");
    expect(compileDocument(doc).hash).toBe(h0);

    g.disconnect(mat.outputs.shape, out.inputs.shape);
    expect(compileDocument(doc).hash).not.toBe(h0);
  });

  it("emits a subtree shared within one function once", () => {
    const doc = emptyDoc();
    const g = doc.implicitGraph;
    const sphere = add(g, new ImpSphere());
    const u = add(g, new ImpUnion());
    const out = add(g, new ImpOutput());
    link(g, sphere, "shape", u, "a");
    link(g, sphere, "shape", u, "b");
    link(g, u, "shape", out, "shape");
    const scene = compileDocument(doc);
    expect(scene.wgsl.match(/length\(p\)/g)?.length).toBe(1);
  });

  it("gives each domain input one function, and refuses exponential expansion", () => {
    // Each level evaluates the previous one at two different points: linear text,
    // exponential inlined size.
    const build = (depth: number) => {
      const doc = emptyDoc();
      const g = doc.implicitGraph;
      let prev: Node = add(g, new ImpSphere());
      for (let i = 0; i < depth; i++) {
        const a = add(g, new ImpTransform());
        const b = add(g, new ImpTransform());
        const u = add(g, new ImpUnion());
        link(g, prev, "shape", a, "shape");
        link(g, prev, "shape", b, "shape");
        link(g, a, "shape", u, "a");
        link(g, b, "shape", u, "b");
        prev = u;
      }
      link(g, prev, "shape", add(g, new ImpOutput()), "shape");
      return compileDocument(doc);
    };

    const small = build(4);
    expect(small.refused).toBe(false);
    expect(small.wgsl.match(/^fn s_/gm)?.length).toBe(8);

    const big = build(12);
    expect(big.expandedSize).toBeGreaterThan(SIZE_LIMIT);
    expect(big.refused).toBe(true);
    expect(errors(big)[0]).toMatch(/too large to compile/);
    expect(big.wgsl).not.toMatch(/^fn s_/m);
  });

  it("compiles group instances separately, with their own params", async () => {
    const { doc, g, sphere } = basicScene();
    const created = nodegraph.createGroup(g, [sphere.id], "implicit_group_0");
    doc.groups.save("implicit_group_0", GraphFamily.IMPLICIT, created.def);

    // a second instance feeding a smooth union with the first
    const inst2 = add(g, new nodegraph.GroupNode());
    inst2.setDefinition("implicit_group_0", created.def);
    inst2.syncToDefinition();
    const xf = [...g.nodes].find((n) => n instanceof ImpTransform)!;
    const smooth = add(g, new ImpSmoothUnion());
    link(g, created.node, Object.keys(created.node.outputs)[0], smooth, "a");
    link(g, inst2, Object.keys(inst2.outputs)[0], smooth, "b");
    link(g, smooth, "shape", xf, "shape");

    let scene = compileDocument(doc);
    expect(errors(scene)).toEqual([]);
    const radiusSlots = scene.slots.filter((s) => s.key === "in:radius");
    expect(radiusSlots.length).toBe(2);
    expect(radiusSlots[0].node).not.toBe(radiusSlots[1].node);
    expect(scene.wgsl.match(/length\(p\)/g)?.length).toBe(2);

    // Editing the definition shows up in both instances without recompiling.
    const defSphere = [...created.def.subgraph.nodes].find((n) => n instanceof ImpSphere)!;
    defSphere.inputs.radius.defaultProp.setValue(4);
    let p = params(scene);
    expect(radiusSlots.map((s) => p[s.offset * 4])).toEqual([4, 4]);

    // An instance override wins over the definition.
    const inner2 = [...inst2.subgraph.nodes].find((n) => n instanceof ImpSphere)!;
    inner2.inputs.radius.defaultProp.setValue(9);
    p = params(scene);
    expect(radiusSlots.map((s) => p[s.offset * 4]).sort()).toEqual([4, 9]);

    // Undo replaces every Node object; a fresh compile rebinds the slots with the same code.
    const restored = restoreDocument(snapshotDocument(doc));
    await restored.resolveGroups();
    const again = compileDocument(restored);
    expect(again.hash).toBe(scene.hash);
    const live = new Set([...restored.rootGraphs()].flatMap(([graph]) => graph.sort().order));
    expect(again.slots.every((s) => live.has(s.node))).toBe(true);
    scene = again;
  });

  it("reads props through nested group definitions", () => {
    const { doc, g, sphere } = basicScene();
    const inner = nodegraph.createGroup(g, [sphere.id], "implicit_group_0");
    doc.groups.save("implicit_group_0", GraphFamily.IMPLICIT, inner.def);
    const outer = nodegraph.createGroup(g, [inner.node.id], "implicit_group_1");
    doc.groups.save("implicit_group_1", GraphFamily.IMPLICIT, outer.def);

    const scene = compileDocument(doc);
    expect(errors(scene)).toEqual([]);
    const slot = scene.slots.find((s) => s.key === "in:radius")!;
    const innerDefSphere = [...inner.def.subgraph.nodes].find((n) => n instanceof ImpSphere)!;
    innerDefSphere.inputs.radius.defaultProp.setValue(42);
    expect(readNodeProp(slot.node, "in:radius")).toBe(42);
    expect(params(scene)[slot.offset * 4]).toBe(42);
  });

  it("reports a cycle instead of recursing", () => {
    const doc = emptyDoc();
    const g = doc.implicitGraph;
    const a = add(g, new ImpUnion());
    const b = add(g, new ImpUnion());
    const out = add(g, new ImpOutput());
    link(g, a, "shape", b, "a");
    link(g, b, "shape", a, "a");
    link(g, b, "shape", out, "shape");
    expect(errors(compileDocument(doc))).toContain("This node is part of a cycle");

    // and through a domain function
    const doc2 = emptyDoc();
    const g2 = doc2.implicitGraph;
    const x = add(g2, new ImpTransform());
    const y = add(g2, new ImpTransform());
    link(g2, x, "shape", y, "shape");
    link(g2, y, "shape", x, "shape");
    link(g2, y, "shape", add(g2, new ImpOutput()), "shape");
    expect(errors(compileDocument(doc2))).toContain("This node is part of a cycle");
  });

  it("rejects links the coercion table forbids, with a fallback", () => {
    const doc = emptyDoc();
    const g = doc.implicitGraph;
    const v = add(g, new MathValue());
    const out = add(g, new ImpOutput());
    link(g, v, "value", out, "shape"); // graph.connect doesn't type-check
    const scene = compileDocument(doc);
    expect(errors(scene)[0]).toMatch(/can't take a float link/);
    expect(scene.wgsl).toContain("return sdf_empty(p);");
  });

  it("applies the output-node rules", () => {
    const doc = emptyDoc();
    expect(compileDocument(doc).messages.map((m) => m.message)).toContain("The implicit graph has no Output node");
    const g = doc.implicitGraph;
    add(g, new ImpOutput());
    add(g, new ImpOutput());
    expect(compileDocument(doc).messages.some((m) => /Only one Output/.test(m.message))).toBe(true);
  });

  it("compiles expression nodes, mapping script errors to the node", () => {
    const doc = emptyDoc();
    const g = doc.implicitGraph;
    const sphere = add(g, new ImpSphere());
    const expr = add(g, new ImpExpr());
    expr.applySpec([{ name: "s", type: "sdf" }, { name: "k", type: "float" }], "sdf");
    expr.props.script.setValue("let q = p + vec3(0.0, sin(p.x * k), 0.0);\ns(q) - 0.1");
    const out = add(g, new ImpOutput());
    link(g, sphere, "shape", expr, "s");
    link(g, expr, "result", out, "shape");

    let scene = compileDocument(doc);
    expect(errors(scene)).toEqual([]);
    golden("expr", scene.wgsl);
    expect(scene.slots.some((s) => s.node === expr && s.key === "in:k")).toBe(true);

    expr.props.script.setValue("s(q) - 0.1");
    scene = compileDocument(doc);
    expect(scene.messages.find((m) => m.node === expr)?.message).toBe('Unknown name "q" (line 1, col 3)');
  });

  it("keeps constant user expressions out of WGSL's const evaluation", () => {
    // Each of these is a compile error in WGSL if written with plain literals.
    const hazards = [
      "1.0 / 0.0",
      "exp(1000.0)",
      "asin(2.0)",
      "clamp(r, 2.0, 1.0)",
      "smoothstep(1.0, 1.0, r)",
      "normalize(vec3(0.0)).x",
      "sqrt(-1.0)",
      "pow(0.0, -1.0)",
      "1.0 % 0.0",
      "log(0.0)",
    ];
    const doc = emptyDoc();
    const g = doc.implicitGraph;
    const expr = add(g, new ImpExpr());
    expr.applySpec([{ name: "r", type: "float" }], "sdf");
    const lets = hazards.map((h, i) => `let h${i} = ${h};`).join("\n");
    expr.props.script.setValue(`${lets}\nlength(p) - ${hazards.map((_, i) => `h${i}`).join(" - ")}`);
    link(g, expr, "result", add(g, new ImpOutput()), "shape");
    const scene = compileDocument(doc);
    expect(errors(scene)).toEqual([]);
    golden("hazards", scene.wgsl);
  });

  it("keeps links a spec change can still carry", () => {
    const doc = emptyDoc();
    const g = doc.implicitGraph;
    const v = add(g, new MathValue());
    const expr = add(g, new ImpExpr());
    expr.applySpec([{ name: "a", type: "float" }], "sdf");
    link(g, v, "value", expr, "a");
    expr.applySpec([{ name: "a", type: "vec3" }], "sdf");
    expect(expr.inputs.a.type).toBe("vec3");
    expect(expr.inputs.a.edges[0]).toBe(v.outputs.value);
    expr.applySpec([{ name: "a", type: "sdf" }], "sdf");
    expect(expr.inputs.a.edges.length).toBe(0);
    expect(v.outputs.value.edges.length).toBe(0);
  });

  it("round-trips expression nodes through a snapshot", () => {
    const doc = emptyDoc();
    const expr = add(doc.implicitGraph, new ImpExpr());
    expr.applySpec([{ name: "r", type: "float" }], "sdf");
    expr.inputs.r.defaultProp.setValue(0.75);
    const back = restoreDocument(snapshotDocument(doc));
    const e2 = [...back.implicitGraph.nodes].find((n) => n instanceof ImpExpr) as ImpExpr;
    expect(e2.inputSpec).toEqual([{ name: "r", type: "float" }]);
    expect(e2.inputs.r.orphaned).toBe(false);
    expect(e2.inputs.r.defaultProp.getValue()).toBe(0.75);
    expect(e2.outputs.result.type).toBe("sdf");
  });

  it("compiles materials, including shader expressions", () => {
    const doc = Document.create();
    const mat = doc.materials[0];
    const expr = add(mat.graph, new ShdExpr());
    const surf = [...mat.graph.nodes].find((n) => n.def.typeName === "ShdPrincipled")!;
    link(mat.graph, expr, "result", surf, "baseColor");
    const second = doc.addMaterial("Red");
    const scene = compileScene({
      implicitGraph: doc.implicitGraph,
      materials: doc.materials.map((m) => ({ id: m.id, graph: m.graph })),
    });
    expect(errors(scene)).toEqual([]);
    expect(scene.wgsl).toContain(`case ${second.id}u: { return material_${second.id}(si); }`);
    golden("materials", scene.wgsl);
  });
});
