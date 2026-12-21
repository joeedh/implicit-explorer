import { describe, expect, it } from "vitest";
import { nodegraph } from "../src/pathux_core.js";
import type { Document } from "../src/core/document/document.js";
import { readFile, writeFile } from "../src/core/file/file_format.js";
import { counterpart } from "../src/graph/codegen/index.js";
import { ImpBox, ImpPlane, ImpSetMaterial, ImpSphere } from "../src/graph/nodes/index.js";
import { buildSample } from "../src/samples/scenes.js";
import { checkScene, formatMessage, listItems, type SceneOptions } from "../src/scene_lang/index.js";
import { params } from "./helpers.js";

/* `use`, and what tools/scene.mjs can ask for besides the text: set, only and section. */

type Files = Record<string, Document>;

const reload = (d: Document) => readFile(writeFile({ document: d })).document!;
const options = (files: Files, more: SceneOptions = {}): SceneOptions => ({
  path: "s",
  loadDocument: (path) => (files[path] !== undefined ? { path, document: files[path] } : undefined),
  ...more,
});

function compile(source: string, files: Files = {}, more?: SceneOptions) {
  const scene = checkScene(source, options(files, more));
  expect(scene.messages.map((m) => m.message)).toEqual([]);
  return { ...scene, compiled: scene.compiled! };
}

function messages(source: string, files: Files = {}, more?: SceneOptions): string[] {
  return checkScene(source, options(files, more)).messages.map((m) => formatMessage(m, "s").split("\n")[0].replace(/^s:/, "").replace(": error:", "").replace(": warning:", " warning:"));
}

/** A file as the app would save it, made from the text of a scene. */
const fileOf = (source: string) => reload(compile(source).document);

const materialNames = (d: Document) => d.materials.map((m) => m.name);
/** The names of the materials that Set Material nodes give, in instances of groups too. */
function painted(d: Document): string[] {
  const out: string[] = [];
  const visit = (g: nodegraph.Graph) => {
    for (const n of g.nodes) {
      if (n instanceof nodegraph.GroupNode) {
        visit(n.subgraph);
      } else if (n instanceof ImpSetMaterial) {
        out.push(d.getMaterial(Number(n.props.material.getValue()))?.name ?? "?");
      }
    }
  };
  visit(d.implicitGraph);
  return out.sort();
}

describe("use", () => {
  const lib = fileOf("group a() { sphere() } group b(m = 1) { box(m) } out a() + b();");

  it("brings in a group with its inputs, exposed settings and materials", async () => {
    const { document } = compile(
      `use mushroom as toadstool from "g"; material blue = principled(#0000ff);
      out toadstool(1.2, capMaterial: blue) + toadstool(cap: 0.5);`,
      { g: reload(await buildSample("groups")) }
    );
    expect(document.groups.entries.map((e) => e.ref)).toEqual(["toadstool"]);
    expect(painted(document).filter((n) => n === "Blue")).toHaveLength(1);
    const nodes = document.implicitGraph.nodes.filter((n) => n instanceof nodegraph.GroupNode);
    expect(nodes.map((n) => n.inputs.height.defaultProp.getValue())).toEqual([1.2, expect.closeTo(0.8)]);
    expect(nodes.map((n) => n.inputs.cap.defaultProp.getValue())).toEqual([expect.closeTo(0.4), 0.5]);
  });

  it("draws the same as the file does, also after saving", async () => {
    const scene = "material stem = principled(#ffeecc); material red = principled(#ff0000); group cap(r = 0.4) { sphere(r).paint(red) } group m(h = 0.8) { capsule(h / 2, 0.1).paint(stem) + cap(0.3).at([0, h, 0]) } out m(1.1);";
    const there = compile(scene);
    const here = compile('use m from "f"; out m(1.1);', { f: fileOf(scene) });
    expect(params(here.compiled).sort()).toEqual(params(there.compiled).sort());
    expect(here.document.groups.entries.map((e) => e.ref).sort()).toEqual(["cap", "m"]);
    expect(painted(here.document)).toEqual(painted(there.document));
    const { document } = here;
    const again = reload(document);
    await again.resolveGroups();
    expect(painted(again)).toEqual(painted(document));
    expect(again.implicitGraph.nodes.every((n) => !(n instanceof nodegraph.GroupNode) || n.definition !== undefined)).toBe(true);
  });

  it("keeps what a nested instance changes, under the scene's material ids", () => {
    const file = fileOf(
      `material a = principled(#ff0000); material b = principled(#00ff00);
      group inner(m: material = a) { sphere(0.3).paint(m) } group outer(x = 1) { inner() + inner(m: b).at([x, 0, 0]) } out outer();`
    );
    const { document } = compile('material first = principled(#0000ff); use outer from "f"; out outer() + box().paint(first);', { f: file });
    expect(painted(document)).toEqual(["A", "B", "First"]);
    expect(materialNames(document)).toEqual(["First", "A", "B"]);
  });

  it("gives names that are taken another one", () => {
    const file = fileOf("material red = principled(#ff0000); group cap() { sphere().paint(red) } group m() { cap() + box() } out m();");
    const { document } = compile('material red = principled(#880000); use m from "dir/lib.implicit"; group cap() { box().paint(red) } out cap() + m();', { "dir/lib.implicit": file });
    expect(document.groups.entries.map((e) => e.ref).sort()).toEqual(["cap", "lib.cap", "m"]);
    expect(materialNames(document)).toEqual(["Red", "Red 2"]);
    expect(painted(document)).toEqual(["Red", "Red 2"]);
  });

  it("keeps a group apart from one inside it that has the name it's given", () => {
    const file = fileOf("group foot() { sphere(0.1) } group leg(h = 1) { foot() + box(h) } out leg();");
    const { document, compiled } = compile('use leg as foot from "f"; out foot(1.2);', { f: file });
    expect(document.groups.entries.map((e) => e.ref).sort()).toEqual(["f.foot", "foot"]);
    expect(params(compiled).sort()).toEqual(params(compile("group foot() { sphere(0.1) } group leg(h = 1) { foot() + box(h) } out leg(1.2);").compiled).sort());
  });

  it("gives every group the name that the scene has for it", () => {
    const { document } = compile('use a as one, b as two from "f"; out one() + two();', { f: lib });
    expect(document.groups.entries.map((e) => e.ref).sort()).toEqual(["one", "two"]);
  });

  it("names a setting after its property when its label can't be a name", () => {
    const file = fileOf("group g() { sphere().repeat([1, 0, 0]) } out g();");
    const { def } = file.groups.find("g")!;
    const repeat = def.subgraph.nodes.find((n) => n.def.typeName === "ImpRepeat")!;
    nodegraph.exposeEntry(def, { kind: "prop", nodeId: repeat.id, propKey: "spacing", label: "高さ" });
    compile('use g from "f"; out g(spacing: [3, 0, 0]);', { f: file });
  });

  it("brings the shader groups of a material along", () => {
    const file = fileOf('shader group rust(c = [0.5, 0.2, 0.1]) { principled(c) } material m = rust(); group g() { sphere().paint(m) } out g();');
    const { document } = compile('use g from "f"; out g();', { f: file });
    expect(document.groups.entries.map((e) => [e.ref, e.family])).toEqual(expect.arrayContaining([["rust", "shader"], ["g", "implicit"]]));
    const inside = document.materials[0].graph.nodes.find((n) => n instanceof nodegraph.GroupNode) as nodegraph.GroupNode;
    expect(inside.definition).toBe(document.groups.find("rust")!.def);
  });

  it("names the settings of a node whose whole panel is exposed", () => {
    const file = fileOf("group g() { sphere().repeat([1, 0, 0]) } out g();");
    const def = file.groups.find("g")!.def;
    const repeat = def.subgraph.nodes.find((n) => n.def.typeName === "ImpRepeat")!;
    nodegraph.exposeEntry(def, { kind: "nodeUI", nodeId: repeat.id });
    const { document } = compile('use g from "f"; out g(spacing: [3, 0, 0], neighbors: false);', { f: file });
    const made = document.implicitGraph.nodes.find((n) => n instanceof nodegraph.GroupNode) as nodegraph.GroupNode;
    const props = made.subgraph.nodeIdMap.get(repeat.id)!.props;
    expect(Array.from(props.spacing.getValue() as ArrayLike<number>)).toEqual([3, 0, 0]);
    expect(props.neighbors.getValue()).toBe(false);
    expect(counterpart(made.subgraph.nodeIdMap.get(repeat.id)!)).toBeDefined();
  });

  it.each<[string, string[]]>([
    ['use c from "f"; out c();', ['1:5 f has no group "c". It has "a", "b"']],
    ['use a from "g"; out a();', ['1:12 Can\'t read "g"']],
    ['use "a.b" from "f"; out sphere();', ['1:5 Give the group a name: use "a.b" as name from ...']],
    ['use a from "x.scene"; out a();', ["1:12 use reads files saved by the app. For another scene, write import instead of use"]],
    ['import a from "x.implicit"; out a();', ["1:15 import reads other scenes. For a group in a file of the app's, write use instead of import"]],
    ['use a, b as sphere from "f"; out a();', ['1:13 "sphere" is already a function of the language']],
    ['use a, b from "f"; out a();', ["1:8 warning: b is never called"]],
    ['use b from "f"; out b(q: 2);', ['1:23 b has no argument "q": b(m = 1)']],
    ['use a as b, from "f"; out b();', ['1:18 Expected "from" after the names, as in use a, b as c from "file.implicit";']],
  ])("%s", (source, want) => {
    expect(messages(source, { f: lib })).toEqual(want);
  });

  it("points messages about the group's nodes at its name", () => {
    const file = fileOf("group g() { sphere().displace(sin(p.x)) } out g();");
    const node = file.groups.find("g")!.def.subgraph.nodes.find((n) => n.def.typeName === "ImpExpr")!;
    node.props.script.setValue("oops" as never);
    expect(messages('use g from "f"; out g();', { f: file })[0]).toMatch(/^1:5 /);
  });
});

describe("set", () => {
  const set = (o: Record<string, string>): SceneOptions => ({ set: new Map(Object.entries(o)) });

  it("gives a let another value, which later ones see", () => {
    const { document } = compile("let r = 0.5; let s = r * 2; out sphere(s);", {}, set({ r: "0.25 + 1" }));
    expect(document.implicitGraph.nodes.find((n) => n instanceof ImpSphere)!.inputs.radius.defaultProp.getValue()).toBe(2.5);
  });

  it("can use what's defined before it, and take a vector", () => {
    const { document } = compile("let a = 2; let v = [1, 1, 1]; out box(v * a);", {}, set({ v: "[a, 3, 4]" }));
    expect(Array.from(document.implicitGraph.nodes.find((n) => n instanceof ImpBox)!.inputs.size.defaultProp.getValue() as ArrayLike<number>)).toEqual([4, 6, 8]);
  });

  it.each<[Record<string, string>, string[]]>([
    [{ radius: "1" }, ['The scene has no let named "radius" to set. Did you mean "radios"?']],
    [{ radios: "1 +" }, ["--set radios:1:4: The scene ends in the middle of an expression"]],
    [{ radios: "1 2" }, ['--set radios:1:3: Unexpected "2"']],
  ])("%o", (values, want) => {
    const got = checkScene("let radios = 1; out sphere(radios);", options({}, set(values))).messages.map((m) => formatMessage(m, "s").split("\n")[0].replace(/^s: error: /, "").replace(" error:", ""));
    expect(got).toEqual(want);
  });
});

describe("only", () => {
  const scene = "let r = 0.5; let a = sphere(r); group g(h = 1) { box(h) } fn two(x) = x + x.at([1, 0, 0]); out a + g(2);";
  const types = (only: string) => compile(scene, {}, { only }).document.implicitGraph.nodes.map((n) => n.def.typeName).sort();

  it("draws a name or an expression of the scene's names, without warnings about the rest", () => {
    expect(types("a")).toEqual(["ImpOutput", "ImpSphere"]);
    expect(types("g(h: 3) - a")).toEqual(["GroupNode", "ImpOutput", "ImpSphere", "ImpSubtract"]);
    expect(types("two(a)")).toEqual(["ImpOutput", "ImpSphere", "ImpTransform", "ImpUnion"]);
  });

  it.each([
    ["r", "--only:1:1 --only draws a shape, not a number"],
    ["g", '--only:1:1 "g" is a function; call it with parentheses'],
    ["b", '--only:1:1 Unknown name "b"'],
  ])("%s", (only, want) => {
    expect(messages(scene, {}, { only })[0]).toBe(want);
  });
});

describe("section", () => {
  it("keeps one side, and paints the cut", () => {
    const { document } = compile("material m = principled(#ff0000); out sphere().paint(m);", {}, { section: { axis: 0, at: 0.25, keep: 1 } });
    const plane = document.implicitGraph.nodes.find((n) => n instanceof ImpPlane)!;
    expect(Array.from(plane.inputs.normal.defaultProp.getValue() as ArrayLike<number>)).toEqual([-1, 0, 0]);
    expect(plane.inputs.offset.defaultProp.getValue()).toBe(-0.25);
    expect(painted(document)).toEqual(["M", "Section"]);
  });
});

describe("the values of a sweep", () => {
  it("are split at the commas between them", () => {
    expect(listItems("1, 2.5,-3")).toEqual(["1", "2.5", "-3"]);
    expect(listItems("[1, 0, 0], [0, 1, 0]")).toEqual(["[1, 0, 0]", "[0, 1, 0]"]);
    expect(listItems("max(1, 2), #ff0000")).toEqual(["max(1, 2)", "#ff0000"]);
    expect(listItems("1, (")).toBeUndefined();
  });
});
