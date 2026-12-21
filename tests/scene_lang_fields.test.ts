import { describe, expect, it } from "vitest";
import { nodegraph } from "../src/pathux_core.js";
import { readFile, writeFile } from "../src/core/file/file_format.js";
import { compileDocument } from "../src/graph/codegen/index.js";
import { ExprNodeBase } from "../src/graph/nodes/index.js";
import { checkScene, formatMessage, type CheckedScene, type SceneOptions } from "../src/scene_lang/index.js";
import { params } from "./helpers.js";

/*
 * The parts of the scene language that make Expression nodes, groups and imports. The rest is in
 * scene_lang.test.ts.
 */

type Files = Record<string, string>;

const options = (files: Files): SceneOptions => ({
  path: "s",
  load: (path) => (files[path] !== undefined ? { path, source: files[path] } : undefined),
});

/** Compiles a scene that must have no messages at all. */
function compile(source: string, files: Files = {}): CheckedScene & { compiled: NonNullable<CheckedScene["compiled"]> } {
  const scene = checkScene(source, options(files));
  expect(scene.messages.map((m) => m.message)).toEqual([]);
  return scene as never;
}

/** Each message as "file:line:column text", with the scene's own file left out. */
function messages(source: string, files: Files = {}): string[] {
  return checkScene(source, options(files)).messages.map((m) => formatMessage(m, "s").split("\n")[0].replace(/^s:/, "").replace(": error:", "").replace(": warning:", " warning:"));
}

/** The script of a graph's only Expression node, and its inputs with what they hold. */
function script(graph: nodegraph.Graph): [string, Record<string, unknown>] {
  const nodes = graph.nodes.filter((n) => n instanceof ExprNodeBase);
  expect(nodes.length).toBe(1);
  const held = Object.entries(nodes[0].inputs).map(([k, s]) => {
    const v = s.defaultProp.getValue() as number | ArrayLike<number>;
    return [k, s.edges.length > 0 ? "linked" : typeof v === "number" ? v : Array.from(v)];
  });
  return [String(nodes[0].props.script.getValue()), Object.fromEntries(held)];
}

const shapeScript = (source: string) => script(compile(source).document.implicitGraph);

describe("fields", () => {
  it("become one Expression node, with noises as its inputs", () => {
    const { document, compiled } = compile("let amp = 0.1; out sphere().displace(amp * noise(p, scale: 3) + 0.01 * sin(p.y * 40));");
    expect(script(document.implicitGraph)).toEqual(["amp * noise + 0.01 * sin(p.y * 40)", { amp: 0.1, noise: "linked" }]);
    expect(document.implicitGraph.nodes.map((n) => n.def.typeName).sort()).toEqual(["ImpDisplace", "ImpExpr", "ImpOutput", "ImpSphere", "TexNoise"]);
    expect(compiled.messages).toEqual([]);
  });

  it("save only the name and type of an input", () => {
    const { document } = compile("let amp = 0.1; out sphere().displace(amp * noise(p));");
    const node = document.implicitGraph.nodes.find((n) => n instanceof ExprNodeBase)!;
    expect(node.inputSpec).toEqual([{ name: "amp", type: "float" }, { name: "noise", type: "float" }]);
  });

  it("work out constants ahead, as an input when a name is involved", () => {
    expect(shapeScript("out sphere().displace(2 * 0.05 * sin(p.x));")).toEqual(["0.1 * sin(p.x)", {}]);
    expect(shapeScript("let a = 0.05; out sphere().displace(2 * a * sin(p.x));")).toEqual(["k * sin(p.x)", { k: 0.1 }]);
    expect(shapeScript("fn wave(a) = a * sin(p.x); out sphere().displace(wave(0.1) + wave(0.2));")).toEqual(["a * sin(p.x) + a2 * sin(p.x)", { a: 0.1, a2: 0.2 }]);
    // each name is one input however often it's used
    expect(shapeScript("let a = 0.1; out sphere().displace(a * sin(p.x) + a * sin(p.y));")).toEqual(["a * sin(p.x) + a * sin(p.y)", { a: 0.1 }]);
  });

  it("keep the shader when a named number changes, and not when a literal does", () => {
    const hash = (s: string) => compile(s).compiled.hash;
    const at = (a: number, b: number) => hash(`let a = ${a}; out sphere().displace(a * sin(p.x * ${b}));`);
    expect(at(0.1, 5)).toBe(at(0, 5));
    expect(at(0.1, 5)).not.toBe(at(0.1, 6));
    // two inputs that happen to be equal stay two
    const two = (a: number, b: number) => hash(`let a = ${a}; let b = ${b}; out sphere().displace(a * sin(p.x) + b * sin(p.y));`);
    expect(two(0.1, 0.1)).toBe(two(0.1, 0.2));
  });

  it("keep lets as lets, once each", () => {
    expect(shapeScript("fn sq(x) = x * x; out field { sq(sq(p.x + 0.1)) + p.y };")[0]).toBe("let x = p.x + 0.1;\nlet x2 = x * x;\nx2 * x2 + p.y");
    // doubling 40 times would never end if lets were pasted in place
    const lets = Array.from({ length: 40 }, (_, i) => `let a${i + 1} = a${i} + a${i};`).join(" ");
    expect(shapeScript(`out field { let a0 = p.x; ${lets} a40 };`)[0].split("\n").length).toBe(41);
  });

  it("write parentheses only where they're needed", () => {
    const one = (e: string) => shapeScript(`out field { ${e} };`)[0];
    expect(one("(p.x - p.y) - p.z")).toBe("p.x - p.y - p.z");
    expect(one("p.x - (p.y - p.z)")).toBe("p.x - (p.y - p.z)");
    expect(one("(p.x + 1) * 2 / (1 + p.y)")).toBe("(p.x + 1) * 2 / (1 + p.y)");
    expect(one("-(p.x + 1) - -0.5")).toBe("-(p.x + 1) - -0.5");
    expect(one("(p * 2).y")).toBe("(p * 2).y");
    expect(one("(-p).y * -p.x")).toBe("(-p).y * -p.x");
  });

  it("rename what a script can't call it", () => {
    expect(shapeScript("let sin = 2; let vec3 = 0.1; out sphere().displace(vec3 * sin(p.x * sin));")).toEqual(["vec3_2 * sin(p.x * sin2)", { vec3_2: expect.closeTo(0.1), sin2: 2 }]);
  });

  it("take vectors of two to four numbers", () => {
    expect(shapeScript("let c = [0.5, 1]; out field { length(p.xz - c) - 0.5 };")).toEqual(["length(p.xz - vec2(cX, cY)) - 0.5", { cX: 0.5, cY: 1 }]);
    expect(shapeScript("out field { length(max(abs(p) - [1, 0.5, 1], 0)) - 0.1 };")[0]).toBe("length(max(abs(p) - vec3(1, 0.5, 1), 0)) - 0.1");
    expect(shapeScript("out field { length([p.x, 0.5 * p.z]) };")[0]).toBe("length(vec2(p.x, 0.5 * p.z))");
  });

  it("can call shapes", () => {
    const { document } = compile("let ball = sphere(0.5); out field(lipschitz: 1.5) { let q = [abs(p.x) - 0.6, p.y, p.z]; min(ball(q), ball(p)) };");
    expect(script(document.implicitGraph)).toEqual(["let q = vec3(abs(p.x) - 0.6, p.y, p.z);\nmin(ball(q), ball(p))", { ball: "linked" }]);
    expect(document.implicitGraph.nodes.find((n) => n instanceof ExprNodeBase)!.props.lipschitz.getValue()).toBe(1.5);
  });

  it("are one node when a let is linked twice", () => {
    const { document } = compile("let w = 0.1 * sin(p.x); out sphere().displace(w) + box().displace(w);");
    expect(document.implicitGraph.nodes.filter((n) => n instanceof ExprNodeBase).length).toBe(1);
  });

  it("have a bound, so Displace doesn't fall back to Steepness", () => {
    compile("let h = 4; out sphere().displace(0.1 * noise(p * 2, scale: 3) / h + 0.02 * sin(p.x * 10));");
  });

  const cases: [string, string[]][] = [
    ["out sphere().displace(p.xz * p);", ['1:23 Can\'t combine vec2 and vec3 with "*"']],
    ["out sphere().displace(p * 2);", ["1:23 displace's amount takes a number, not a vector that changes over space"]],
    ["out sphere() * p.x;", ['1:5 "*" can\'t combine a shape and a number that changes over space']],
    ["out sphere().displace(p.x & p.y);", ['1:23 "&" can\'t combine a number that changes over space and a number that changes over space']],
    ["out sphere().displace(p.x / 0);", ["1:23 This divides by zero"]],
    ["out sphere().displace(length(p, p));", ["1:23 length takes 1 argument, not 2. Usage: length(v)"]],
    ["out sphere().displace(p.size);", ['1:25 There\'s no ".size" on a vector that changes over space']],
    ["out sphere().displace([1, 2].z);", ['1:30 There\'s no ".z" on a vector of 2 numbers']],
    ["out field { p };", ["1:11 field's distance is a number, not a vector that changes over space"]],
    ["out field();", ["1:5 field is called as field(lipschitz: 1.5) { distance }"]],
    ["let s = sphere(); out field { s(2) };", ["1:31 A shape is called with one point, as in s(p)"]],
    ["material m = principled(roughness: p.x * 2); out sphere().paint(m);", ["1:36 The point names here are P, Plocal, N and V"]],
    ["let s = sphere(); material m = principled(roughness: s(Plocal)); out s.paint(m);", ["1:54 A material can't call a shape"]],
    ["let toString = 1; out sphere();", ['1:5 "toString" can\'t be a name']],
  ];
  it.each(cases)("%s", (source, want) => {
    expect(messages(source)).toEqual(want);
  });
});

/** The definition of a group, and each instance's value for one of the nodes inside. */
function group(scene: CheckedScene, ref: string): nodegraph.GroupDef {
  return scene.document.groups.find(ref)!.def;
}

const exposed = (def: nodegraph.GroupDef) => def.exposed.map((e) => `${e.label}=${String(e.propKey)}`);

describe("groups", () => {
  it("make one definition, and an instance for each call", () => {
    const scene = compile("group ball(r = 0.5) { sphere(r) } out ball() + ball(1).at([2, 0, 0]);");
    expect(scene.document.groups.entries.map((e) => e.ref)).toEqual(["ball"]);
    const instances = scene.document.implicitGraph.nodes.filter((n) => n instanceof nodegraph.GroupNode);
    expect(instances.map((n) => n.inputs.r.defaultProp.getValue())).toEqual([0.5, 1]);
  });

  it("draw what an fn with the same body does", () => {
    const body = "(r = 0.8, at = [1, 0, 0], tilt = [0, 0, 5]) { sphere(r).at(at, rotate: tilt) - box([0.1, 2, 0.1]) }";
    const [a, b] = ["group", "fn"].map((word) => compile(`${word} g${body.replaceAll("at = ", "to = ").replace(".at(at", ".at(to")} out g(1.5) + g(to: [0, 0, 2], tilt: [0, 0, 30]);`).compiled);
    expect(a.hash).toBe(b.hash);
    expect([...params(a)]).toEqual([...params(b)]);
  });

  it("turn a parameter that fills a setting into an exposed setting", () => {
    const scene = compile("material a = principled(); material b = principled(); group g(tilt = [0, 0, 10], m: material = a) { box().at(rotate: tilt).paint(m) } out g() + g([0, 0, 40], m: b);");
    const def = group(scene, "g");
    expect(Object.keys(def.inputs)).toEqual([]);
    expect(exposed(def).sort()).toEqual(["M=material", "Tilt=rotate"]);
    const instances = scene.document.implicitGraph.nodes.filter((n) => n instanceof nodegraph.GroupNode);
    const inside = instances.map((g) => {
      const at = g.subgraph.nodes.find((n) => n.def.typeName === "ImpTransform")!;
      const paint = g.subgraph.nodes.find((n) => n.def.typeName === "ImpSetMaterial")!;
      return [Array.from(at.props.rotate.getValue() as ArrayLike<number>), paint.props.material.getValue()];
    });
    expect(inside).toEqual([[[0, 0, 10], 1], [[0, 0, 40], 2]]);
  });

  it("set both when a parameter is an input and a setting", () => {
    const scene = compile("group g(r = 0.5) { sphere(r).twist(10, reach: r) } out g(1.25);");
    expect(Object.keys(group(scene, "g").inputs)).toEqual(["r"]);
    expect(exposed(group(scene, "g"))).toEqual(["R=reach"]);
    expect([...params(scene.compiled)].filter((v) => v === 1.25).length).toBe(2);
  });

  it("take choices", () => {
    const one = (k: string) => compile(`group g(k = "simplex") { sphere().displace(0.1 * noise(p, kind: k)) } out g(${k});`).compiled.hash;
    expect(one('"Simplex"')).toBe(one(""));
    expect(one('"value"')).not.toBe(one(""));
  });

  it("take shapes", () => {
    const scene = compile("group pair(s: shape, gap = 1) { s.at([gap, 0, 0]) + s.at([-1, 0, 0]) } out pair(box(0.3)) + pair(sphere(0.2), 2).at([0, 1, 0]);");
    expect(Object.keys(group(scene, "pair").inputs)).toEqual(["s", "gap"]);
  });

  it("can return several results", () => {
    const scene = compile("group post(h = 1) { let s = box([0.1, h, 0.1]); { shape: s, top: h * 1.5 } } let a = post(0.5); out a.shape + sphere(0.2).at([0, a.top, 0]);");
    expect(Object.keys(group(scene, "post").outputs)).toEqual(["shape", "top"]);
  });

  it("can use groups, shapes and fields from outside", () => {
    const scene = compile("let post = cylinder(0.1); let w = 0.1 * sin(p.x); group a(r = 1) { sphere(r).displace(w) } group b(r = 0.3) { a(r) + a(r * 2).at([1, r, 0]) + post } out b() + post.displace(w).at([3, 0, 0]);");
    expect(scene.document.groups.entries.map((e) => e.ref).sort()).toEqual(["a", "b"]);
  });

  it("work in materials", () => {
    const scene = compile("shader group speck(c: color, k = 0.5) { principled(mix(c, c * k, noise(Plocal, scale: 8)), roughness: 0.4) } material m = speck(#ff8800); material n = speck(0.2, k: 0.1); out sphere().paint(m) + box(0.4).paint(n);");
    expect(scene.document.groups.find("speck")!.family).toBe("shader");
  });

  it("keep their values and the shader through a file", async () => {
    const { document, compiled } = compile("group a(t = [0, 0, 1]) { box().at(rotate: t) } group b(r = 1) { a([0, 0, 30]) + sphere(r) } out b() + b(2).at([4, 0, 0]);");
    const loaded = readFile(writeFile({ document })).document!;
    await loaded.resolveGroups();
    const again = compileDocument(loaded);
    expect(again.messages).toEqual([]);
    expect(again.hash).toBe(compiled.hash);
    expect([...params(again)]).toEqual([...params(compiled)]);
  });

  it("show their comments as tooltips", () => {
    const scene = compile("/// A ball\n/// on the ground\ngroup ball(\n/// How big\nr = 0.5, s = 1) { sphere(r * s) } out ball();");
    const def = group(scene, "ball");
    expect(def.outputs.shape.defaultProp.description).toBe("A ball on the ground");
    expect([def.inputs.r, def.inputs.s].map((i) => i.defaultProp.description)).toEqual(["How big", "S of the ball"]);
  });

  const cases: [string, string[]][] = [
    ["group g(a = 5) { box().at(rotate: [0, 0, a]) } out g();", ["1:35 at's rotate is a setting, which can take a group's parameter but not math on one. Use fn instead of group, or pass in the finished value"]],
    ["group a(t = [0, 0, 1]) { box().at(rotate: t) } group b(u = [0, 0, 2]) { a(u) } out b();", ["1:75 t is a setting inside a, so another group's parameter can't be passed on to it. Make one of the two an fn"]],
    ["material m = principled(); group a(k: material) { box().paint(k) } group b(k: material = m) { a(k) } out b();", ["1:97 k is a setting inside a, so another group's parameter can't be passed on to it. Make one of the two an fn"]],
    ["group g(n = 3) { union(for i in range(n): sphere().at([i, 0, 0])) } out g();", ["1:39 range needs numbers known while compiling, and a group is compiled once for all its calls. Use fn instead of group"]],
    ["group g(r = 1) { sphere().twist(10, reach: r) } out g(p.x);", ["1:55 r is a setting inside g, so it can't change over space"]],
    ['group g(k = "simplex") { sphere().displace(0.1 * noise(p, kind: k)) } out g("perlin");', ['1:77 noise\'s kind has no "perlin". It\'s one of "gradient", "value", "simplex", "wavelet"']],
    ["group g(s) { sphere() } out g(1);", ["1:9 s needs a type or a default, as in s: shape or s = 1"]],
    ["group g(s: vec3 = 1) { sphere().at(s) } out g();", ["1:19 g's s takes a vector, such as [0, 1, 0], not a number"]],
    ["group g(s: number) { sphere() } out g();", ["1:12 A parameter's type is one of float, vec3, color, shape, surface, material"]],
    ["group g(s: shape) { s } out g();", ["1:29 g needs a shape for s: g(s)"]],
    ["group g(s: surface) { sphere() } out g();", ["1:12 Only a shader group can take surfaces"]],
    ["group g(r = 1) { g(r) } out g();", ['1:18 Unknown function "g"']],
    ["group g() { true } out g();", ["1:13 A group can't return true or false"]],
    ["group g(a = 1, b = 2) { sphere(a) } group h() = box(); out g();", ["1:16 warning: b is never used", "1:43 warning: h is never called"]],
    ["fn f(a: float) = sphere(a); out f(1);", ["1:9 An fn's parameters have no types; they take anything"]],
    ["shader group v(k = 0.5) { noise(Plocal) * k } out sphere().displace(v());", ["1:69 v only works in a material, not in the shape"]],
    // every instance has the warning, and it's shown once, on the text of the group
    ["group g(r = 1) { sphere(r).displace(p.x * p.y) } out g() + g(2).at([3, 0, 0]);", ["1:18 warning: How fast Amount changes isn't known here, so Steepness is used; set it to the most Amount changes per unit"]],
  ];
  it.each(cases)("%s", (source, want) => {
    expect(messages(source)).toEqual(want);
  });
});

describe("imports", () => {
  it("bring in names, and only the materials and groups in use", () => {
    const { document } = compile('import a, k, m from "lib.scene"; out a(k).paint(m);', {
      "lib.scene": 'import dot3 from "b.scene"; material m = principled(); material other = principled(); let k = 0.4; group a(r = 1) { sphere(r) + dot3() } group c() = box(); out c();',
      "b.scene": "group dot3() = box(0.1);",
    });
    expect(document.materials.map((m) => m.name)).toEqual(["M"]);
    expect(document.groups.entries.map((e) => e.ref)).toEqual(["a", "dot3"]);
  });

  it("rename a group whose name is taken, and never the scene's own", () => {
    const lib = { "lib.scene": "group g() = sphere(); fn h() = g();" };
    for (const out of ["g() + h()", "h() + g()"]) {
      const { document } = compile(`import h from "lib.scene"; group g() = box(); out ${out};`, lib);
      const inside = (ref: string) => document.groups.find(ref)!.def.subgraph.nodes.map((n) => n.def.typeName);
      expect(inside("g")).toContain("ImpBox");
      expect(inside("lib.g")).toContain("ImpSphere");
    }
  });

  it("read a file once, so its materials stay one", () => {
    const files = { "a.scene": 'import m from "m.scene"; fn a() = sphere().paint(m);', "b.scene": 'import m from "m.scene"; fn b() = box().paint(m);', "m.scene": "material m = principled();" };
    expect(compile('import a from "a.scene"; import b from "b.scene"; out a() + b();', files).document.materials.length).toBe(1);
  });

  const cases: [string, Files, string[]][] = [
    ['import a from "no.scene"; out a();', {}, ['1:15 Can\'t read "no.scene"']],
    ['import mushrom from "lib.scene"; out mushrom();', { "lib.scene": "group mushroom() = sphere();" }, ['1:8 lib.scene doesn\'t define "mushrom". Did you mean "mushroom"?']],
    ['import a from "lib.scene"; out a(1);', { "lib.scene": "group a(r = 1) { sphere(q) }" }, ['lib.scene:1:25 Unknown name "q"']],
    ['import a from "a.scene"; out a();', { "a.scene": 'import b from "b.scene"; fn a() = b();', "b.scene": 'import a from "a.scene"; fn b() = sphere();' }, ["b.scene:1:15 This import goes in a circle"]],
    ['import a from "s"; out sphere();', { s: "" }, ["1:15 This import goes in a circle"]],
    ['import k from "lib.scene"; out sphere();', { "lib.scene": "let k = 1; let unused = 2;" }, ["1:8 warning: k is never used"]],
    ['import a "lib.scene"; out a();', {}, ['1:10 Expected "from" after the names, as in import a, b from "file.scene";']],
  ];
  it.each(cases)("%s", (source, files, want) => {
    expect(messages(source, files)).toEqual(want);
  });

  it("say which file a message is in, and where it was called from", () => {
    const [m] = checkScene('import a from "lib.scene";\nout a(1);', options({ "lib.scene": "fn a(r) = box(r).at(r);" })).messages;
    expect(formatMessage(m, "s").split("\n")).toEqual([
      "lib.scene:1:21: error: at's translate takes a vector, such as [0, 1, 0], not a number",
      "  fn a(r) = box(r).at(r);",
      "                      ^",
      "  in a, called at s:2:5",
    ]);
  });
});
