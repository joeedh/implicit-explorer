import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RenderMode } from "../src/core/document/render_enums.js";
import { readFile, writeFile } from "../src/core/file/file_format.js";
import { compileDocument } from "../src/graph/codegen/index.js";
import { BUILTINS } from "../src/graph/expr/index.js";
import { CONSTANT_FUNCTIONS, constantCall, rand } from "../src/scene_lang/constants.js";
import { buildScene, checkScene, describeFunction, formatMessage, functionList, functionReference, type CheckedScene, type SceneOptions } from "../src/scene_lang/index.js";
import { listedNodes, nodeFunctions, WITHOUT_FUNCTION } from "../src/scene_lang/names.js";
import { SPECIAL_FUNCTIONS } from "../src/scene_lang/special.js";
import { num } from "../src/scene_lang/values.js";
import { buildSample } from "../src/samples/scenes.js";
import { params } from "./helpers.js";

const scenes = new URL("../scenes/", import.meta.url);
const read = (name: string) => readFileSync(new URL(`${name}.scene`, scenes), "utf8").replace(/\r\n/g, "\n");

const options = (files: Record<string, string>): SceneOptions => ({
  path: "s",
  load: (path) => (files[path] !== undefined ? { path, source: files[path] } : undefined),
});

/** Compiles a scene that must have no messages at all. */
function compile(source: string, files: Record<string, string> = {}): CheckedScene & { compiled: NonNullable<CheckedScene["compiled"]> } {
  const scene = checkScene(source, options(files));
  expect(scene.messages.map((m) => m.message)).toEqual([]);
  return scene as never;
}

/** Each message as "line:column text", with warnings marked. */
function messages(source: string, files: Record<string, string> = {}): string[] {
  return checkScene(source, options(files)).messages.map((m) => {
    const [place, ...rest] = formatMessage(m, "s").split("\n")[0].split(": ");
    return `${place.replace(/^s:?/, "")} ${rest.join(": ").replace(/^error: /, "")}`.trim();
  });
}

/** The values a shape or constant ends up with, as the parameter of a sphere's radius. */
function constant(expr: string): number {
  const { document } = compile(`out sphere(${expr});`);
  return Number(document.implicitGraph.nodes.find((n) => n.def.typeName === "ImpSphere")!.inputs.radius.defaultProp.getValue());
}

function typeNames(source: string): string[] {
  const { document, messages: found } = buildScene(source);
  expect(found).toEqual([]);
  return document.implicitGraph.nodes.map((n) => n.def.typeName).sort();
}

describe("scenes/", () => {
  it.each(["tower", "blend", "colonnade", "elf", "gyroid"])("%s is the same scene as the sample", async (name) => {
    const scene = compile(read(name));
    const sample = await buildSample(name);
    const want = compileDocument(sample);
    expect(scene.compiled.hash).toBe(want.hash);
    expect([...params(scene.compiled)]).toEqual([...params(want)]);
    expect(scene.document.materials.length).toBe(sample.materials.length);
    expect(JSON.stringify(scene.document.renderSettings)).toBe(JSON.stringify(sample.renderSettings));
  });

  it.each(readdirSync(scenes).map((f) => f.replace(/\.scene$/, "")))("%s compiles without messages, and survives a file", async (name) => {
    const { compiled, document } = compile(read(name), { "mushroom.scene": read("mushroom") });
    const loaded = readFile(writeFile({ document })).document!;
    await loaded.resolveGroups();
    expect(compileDocument(loaded).hash).toBe(compiled.hash);
  });

  it("builds the same bytes every time", () => {
    const bytes = () => writeFile({ document: buildScene(read("elf")).document });
    expect(bytes()).toEqual(bytes());
  });

  it("keeps the shader when only a value changes", () => {
    const source = read("tower");
    const hash = compile(source).compiled.hash;
    for (const [from, to] of [["twist(35", "twist(20"], ["[0.4, 1.5, 0.4]", "[0.3, 1.2, 0.4]"], ["plane(-1.5)", "plane(-2)"], ["roughness: 0.15", "roughness: 0.4"]]) {
      expect(source).toContain(from);
      expect(compile(source.replace(from, to)).compiled.hash).toBe(hash);
    }
  });

  it("changes the shader in the cases the guide lists", () => {
    const hash = (s: string) => compile(s).compiled.hash;
    expect(hash("out sphere(1).scale(2);")).not.toBe(hash("out sphere(1).scale([2, 1, 1]);"));
    expect(hash("material m = principled(subsurface: 0); out sphere(1).paint(m);")).not.toBe(hash("material m = principled(subsurface: 1); out sphere(1).paint(m);"));
    expect(hash("out sphere(1).repeat([3, 0, 0]);")).not.toBe(hash("out sphere(1).repeat([3, 3, 0]);"));
  });
});

describe("the functions", () => {
  it("cover every listed node once", () => {
    const names = listedNodes().map((c) => new c().def.typeName);
    const covered = [...nodeFunctions().values()].map((f) => new f.cls().def.typeName);
    expect([...covered, ...Object.keys(WITHOUT_FUNCTION)].sort()).toEqual([...names].sort());
  });

  it("don't share names with the math functions", () => {
    for (const name of [...nodeFunctions().keys(), ...SPECIAL_FUNCTIONS.keys()]) {
      expect(CONSTANT_FUNCTIONS.has(name), name).toBe(false);
      // select means the same in both
      expect(name in BUILTINS && name !== "select", name).toBe(false);
    }
  });

  it("can each be called with all their defaults written out", () => {
    const stand: Record<string, string> = { sdf: "sphere()", surface: "principled()", material: "m" };
    for (const fn of [...nodeFunctions().values()].filter((f) => !SPECIAL_FUNCTIONS.has(f.name))) {
      const args = fn.params.filter((p) => p.required || p.defaultText !== undefined).map((p) => `${p.key}: ${p.defaultText ?? stand[p.type]}`);
      const out = fn.outputs[0];
      const call = `${fn.name}(${args.join(", ")})${fn.outputs.length > 1 ? `.${out.key}` : ""}`;
      const vector = out.type === "vec3" || out.type === "color";
      const shape = out.type === "sdf" ? call : fn.family === "shader" ? "sphere().paint(m)" : `sphere().displace(${vector ? `(${call}).x` : call})`;
      const inMaterial = out.type === "surface" ? call : vector ? `principled(${call})` : `principled(roughness: ${call})`;
      const isShader = fn.family === "shader";
      const source = `material m = principled(); ${isShader ? `material n = ${inMaterial};` : ""} out ${shape};`;
      const errors = checkScene(source).messages.filter((m) => !m.warning).map((m) => m.message);
      expect(errors, source).toEqual([]);
    }
  });

  it("have a reference that's up to date", () => {
    const file = new URL("../docs/scene-functions.md", import.meta.url);
    const text = functionReference();
    if (process.env.UPDATE_GOLDEN === "1") {
      writeFileSync(file, text);
    }
    expect(existsSync(file)).toBe(true);
    expect(text).toBe(readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
    expect(functionList()).toContain("box(size = [1, 1, 1], rounding = 0)");
    expect(describeFunction("box")).toContain("Distance from the center to each face, per axis");
    expect(describeFunction("nothing")).toBeUndefined();
  });
});

describe("the guide", () => {
  const guide = readFileSync(new URL("../docs/scene-language.md", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const examples = [...guide.matchAll(/```scene\n([\s\S]*?)```/g)].map((m) => m[1]);

  it("has examples that compile", () => {
    expect(examples.length).toBeGreaterThan(4);
    for (const source of examples) {
      compile(source, { "mushroom.scene": read("mushroom") });
    }
  });
});

describe("constants", () => {
  it("follow the usual precedence", () => {
    expect(constant("1 + 2 * 3")).toBe(7);
    expect(constant("(1 + 2) * 3")).toBe(9);
    expect(constant("10 - 4 - 3")).toBe(3);
    expect(constant("-2 * -3")).toBe(6);
    expect(constant("--2")).toBe(2);
    expect(constant("[1, 2, 3].y")).toBe(2);
    expect(constant("-[1, -2, 3].y")).toBe(2);
  });

  it("follow the rules of Expression scripts", () => {
    expect(constant("-1 % 3")).toBe(2);
    expect(constant("pow(-2, 2)")).toBe(4);
    expect(constant("sin(radians(90))")).toBeCloseTo(1);
    expect(constant("length([3, 4, 0] * 2)")).toBe(10);
    expect(constant("mix(1, 3, 0.25)")).toBe(1.5);
    expect(constant("select(1, 2, 3 > 2 && !(1 == 2))")).toBe(2);
    expect(constantCall("smoothstep", [num(0), num(2), num(1)])).toEqual(num(0.5));
  });

  it("have every script built-in that makes sense for them", () => {
    const missing = Object.keys(BUILTINS).filter((k) => !CONSTANT_FUNCTIONS.has(k) && !SPECIAL_FUNCTIONS.has(k));
    expect(missing).toEqual(["any", "all", "vec2", "vec3", "vec4"]);
  });

  it("read colors as sRGB", () => {
    const { document } = compile("material m = principled(#ff8000); out sphere().paint(m);");
    const color = Array.from(document.materials[0].graph.nodes.find((n) => n.def.typeName === "ShdPrincipled")!.inputs.baseColor.defaultProp.getValue() as ArrayLike<number>);
    expect(color[0]).toBeCloseTo(1);
    expect(color[1]).toBeCloseTo(0.2159, 3);
    expect(color[2]).toBe(0);
  });

  it("have random numbers that stay the same and spread out", () => {
    expect(constant("rand(3)")).toBeCloseTo(rand(3));
    expect(constant("rand(3, 5, 6)")).toBeCloseTo(5 + rand(3));
    const v = Array.from({ length: 1000 }, (_, i) => rand(i));
    expect(v.reduce((a, b) => a + b) / 1000).toBeCloseTo(0.5, 1);
    for (let i = 0; i < 10; i++) {
      expect(v.filter((x) => Math.floor(x * 10) === i).length).toBeGreaterThan(60);
    }
  });
});

describe("building", () => {
  it("shares a let, and makes new nodes for each call of an fn", () => {
    expect(typeNames("let s = sphere(); out s + s.at([1, 0, 0]);").filter((n) => n === "ImpSphere").length).toBe(1);
    expect(typeNames("fn s() = sphere(); out s() + s().at([1, 0, 0]);").filter((n) => n === "ImpSphere").length).toBe(2);
  });

  it("pairs up a union's shapes, and takes loops among them", () => {
    const four = compile("out union(for i in range(4): sphere().at([i, 0, 0]));").compiled.hash;
    const written = "let a = sphere().at([0, 0, 0]); let b = sphere().at([1, 0, 0]); let c = sphere().at([2, 0, 0]); let d = sphere().at([3, 0, 0]);";
    expect(compile(`${written} out (a + b) + (c + d);`).compiled.hash).toBe(four);
    expect(compile(`${written} out a + b + c + d;`).compiled.hash).not.toBe(four);
    expect(typeNames("out union(for x in [1, -1]: for y in range(3): sphere().at([x, y, 0]), box());").filter((n) => n === "ImpUnion").length).toBe(6);
  });

  it("binds & tighter than + and -", () => {
    const a = "let a = sphere(); let b = box(); let c = torus();";
    expect(compile(`${a} out a + b & c;`).compiled.hash).toBe(compile(`${a} out a + (b & c);`).compiled.hash);
  });

  it("joins more than two shapes in order", () => {
    const loop = compile("out join(for i in range(3): sphere(0.5).at([i, 0, 0]), blend: 0.2);");
    const chain = compile("out sphere(0.5).at([0, 0, 0]).join(sphere(0.5).at([1, 0, 0]), 0.2).join(sphere(0.5).at([2, 0, 0]), 0.2);");
    expect(loop.compiled.hash).toBe(chain.compiled.hash);
    expect([...params(loop.compiled)]).toEqual([...params(chain.compiled)]);
  });

  it("gives an fn the names from where it was written, and defaults that use its other parameters", () => {
    expect(constant("1")).toBe(1);
    const { document } = compile("let r = 2; fn f(a, b = a * r) = sphere(a + b); fn g(r) = f(r); out g(5);");
    expect(document.implicitGraph.nodes.find((n) => n.def.typeName === "ImpSphere")!.inputs.radius.defaultProp.getValue()).toBe(15);
  });

  it("links the outputs of nodes", () => {
    expect(typeNames("out sphere().displace(noise(p, scale: 3));")).toEqual(["ImpDisplace", "ImpOutput", "ImpSphere", "TexNoise"]);
    // a constant isn't something a noise's Vector can hold
    expect(typeNames("out sphere().displace(noise([1.5, 0, 0]));")).toContain("VecCompose");
    expect(typeNames("out sphere().displace(cells(p).cell);")).toContain("TexCells");
    expect(typeNames("out sphere().displace(noise([p.x, 0, 0]));")).toEqual(["ImpDisplace", "ImpExpr", "ImpOutput", "ImpSphere", "TexNoise"]);
  });

  it("sets choices without regard to case", () => {
    for (const kind of ["simplex", "Simplex"]) {
      const { document } = compile(`out sphere().displace(noise(p, kind: "${kind}"));`);
      expect(document.implicitGraph.nodes.find((n) => n.def.typeName === "TexNoise")!.props.kind.getValue()).toBe(2);
    }
  });

  it("names materials, and makes one when there are none", () => {
    const { document } = compile('material redCap = principled(); material w "Wood (Gabor)" = emission(); out sphere().paint(redCap) + box().paint(w);');
    expect(document.materials.map((m) => m.name)).toEqual(["Red cap", "Wood (Gabor)"]);
    expect(compile("out sphere();").document.materials.length).toBe(1);
  });

  it("takes a block for a material", () => {
    const { document } = compile("material m = { let n = noise(Plocal, scale: 9); principled(roughness: n, metallic: 1) } out sphere().paint(m);");
    expect(document.materials[0].graph.nodes.map((n) => n.def.typeName).sort()).toEqual(["ShdOutput", "ShdPrincipled", "TexNoise"]);
  });

  it("sets render settings", () => {
    const { document } = compile('render { mode: "path trace", targetSamples: 64, denoise: false, sunDirection: [1, 2, 3], } out sphere();');
    const rs = document.renderSettings;
    expect([rs.mode, rs.targetSamples, rs.denoise, ...rs.sunDirection]).toEqual([RenderMode.PATH_TRACE, 64, false, 1, 2, 3]);
  });
});

describe("messages", () => {
  const cases: [string, string[]][] = [
    ["out sphre(1);", ['1:5 Unknown function "sphre". Did you mean "sphere"?']],
    ["let a = 1; out sphere(b);", ['1:23 Unknown name "b"']],
    ["out sphere(raduis: 1);", ['1:12 sphere has no argument "raduis". Did you mean "radius"?']],
    ["out box(halfSize: 1);", ['1:9 box has no argument "halfSize". Did you mean "size"?']],
    ["out sphere(1, 2);", ["1:15 Too many arguments: sphere(radius = 1)"]],
    ["out sphere(1, radius: 2);", ["1:12 Too many arguments: sphere(radius = 1)"]],
    ["out sphere([1, 2, 3]);", ["1:12 sphere's radius takes a number, not a vector"]],
    ["out sphere().at(2);", ["1:17 at's translate takes a vector, such as [0, 1, 0], not a number"]],
    ["out plane(normal: 2);", ["1:19 plane's normal takes a vector, such as [0, 1, 0], not a number"]],
    ["out join(sphere(), 0.2);", ["1:5 join needs at least two shapes"]],
    ["out sphere().paint(#ff0000);", ["1:20 paint's material takes a material, not a vector"]],
    ["out sphere().paint();", ["1:14 paint needs a material for material: paint(shape, material)"]],
    ['out sphere().displace(noise(p, kind: "perlin"));', ['1:38 noise\'s kind has no "perlin". It\'s one of "gradient", "value", "simplex", "wavelet"']],
    ["out sphere().displace(cells(p));", ["1:23 displace's amount takes a number, not the outputs of cells. Pick one with .distance or .cell"]],
    ["out sphere().displace(cells(p).size);", ['1:32 cells has no output "size". It has distance and cell']],
    ["out sphere().displace(0.1, steepness: noise(p));", ["1:39 displace's steepness takes a number, not a number that changes over space. It's a setting of the node, so it can't change over space"]],
    ["out sphere().rockDetail(octaves: 20);", ["1:34 warning: rockDetail's octaves should be from 1 to 8"]],
    ["out sphere(1 / 0);", ["1:12 This divides by zero"]],
    ["out sphere() * box();", ['1:5 "*" can\'t combine two shapes; use +, - or &']],
    ["out sphere() + 1;", ['1:5 "+" can\'t combine a shape and a number']],
    ["out sphere", ['1:10 Expected ";" to end this, but the scene ends here']],
    ["out sphere;", ['1:5 "sphere" is a function; call it with parentheses']],
    ["let a = 1; let a = 2; out sphere(a);", ['1:16 "a" is already defined']],
    ["let p = 1; out sphere(p);", ['1:5 "p" is a name of the language']],
    ["let out = 1; out sphere();", ['1:5 "out" is a word of the language and can\'t be a name']],
    ["r = 1; out sphere();", ['1:1 Write "let r = ..." to name something']],
    ["lte r = 1; out sphere();", ['1:1 Expected a statement (let, material, fn, group, shader, import, use, render, out), not "lte". Did you mean "let"?']],
    ['use g from "a.implicit"; out sphere();', ['1:12 Can\'t read "a.implicit"']],
    ["out sphere(); out box();", ["1:15 A scene has one out; join shapes with + or union"]],
    ["fn sphere(r) = box(r); out box();", ['1:4 "sphere" is already a function of the language']],
    ["fn f(a, b) = sphere(a + b); out f(1);", ["1:33 f needs a value for b: f(a, b)"]],
    ["fn f(a) = f(a); out f(1);", ['1:11 Unknown function "f"']],
    ["material m = sphere(); out box().paint(m);", ["1:14 A material needs a surface, such as principled(...), not a shape"]],
    ["material m = principled(roughness: noise(p)); out box().paint(m);", ["1:36 The point names here are P, Plocal, N and V"]],
    ["out sphere().displace(gabor());", ["1:23 gabor only works in a material, not in the shape"]],
    ["render { mode: 1 } out sphere();", ['1:16 mode is one of "preview", "pathTrace"']],
    ["render { sunStrenght: 1 } out sphere();", ['1:10 There\'s no render setting "sunStrenght". Did you mean "sunStrength"?']],
    ["render { maxBounces: 2.5 } out sphere();", ["1:22 maxBounces takes a whole number, not a number"]],
    ["let c = #12345; out sphere();", ["1:9 A color is # and six hex digits, such as #c87f4a"]],
    ["out union(for i in 3: sphere(i));", ["1:20 A loop goes over range(...) or a list known while compiling, not a number"]],
    ["out union(for i in range(100000): sphere(i));", ["1:20 This range has 100000 steps; the most is 10000"]],
    ["let c = 1; fn f() = sphere(); out sphere();", ["1:5 warning: c is never used", "1:15 warning: f is never called, so its body wasn't checked"]],
    ["out box(round: 1);", ['1:9 box has no argument "round". Did you mean "rounding"?']],
    ["", ['The scene draws nothing. End it with "out" and a shape']],
  ];

  it.each(cases)("%s", (source, want) => {
    expect(messages(source)).toEqual(want);
  });

  it("reports every statement that's wrong, not only the first", () => {
    const source = "let a = box(;\nlet b = sphere(1;\nmaterial m = principled(rough: 1);\nout a + b.paint(m);";
    expect(messages(source).map((m) => m.split(" ")[0])).toEqual(["1:13", "2:16", "3:25"]);
  });

  it("doesn't report uses of what failed", () => {
    expect(messages("fn f(a = sphere(a);\nout f(1) + f(2);")).toHaveLength(1);
    expect(messages("let s = sphere(q); out s.twist(3).at([1, 0, 0]) + box();")).toEqual(['1:16 Unknown name "q"']);
  });

  it("finds the end of a statement with an error inside a block", () => {
    const source = "fn f() { let a = 1 +; sphere(a) }\nout sphre();";
    expect(messages(source).map((m) => m.split(" ")[0])).toEqual(["1:21", "2:5"]);
  });

  it("shows the line, marks the place and says where an fn was called", () => {
    const source = "fn post(x) = box(x).at(x);\nout post(2);";
    const [m, ...rest] = checkScene(source, { path: "a.scene" }).messages;
    expect(rest).toEqual([]);
    expect(formatMessage(m, "a.scene").split("\n")).toEqual([
      "a.scene:1:24: error: at's translate takes a vector, such as [0, 1, 0], not a number",
      "  fn post(x) = box(x).at(x);",
      "                         ^",
      "  in post, called at a.scene:2:5",
    ]);
  });

  it("reports a mistake inside a loop once", () => {
    expect(messages("out union(for i in range(50): sphere().at(i));").length).toBe(1);
  });

  it("puts the codegen's messages on the text", () => {
    const source = "out sphere().twist(noise(p));";
    expect(messages(source)).toHaveLength(1);
    expect(messages(source)[0]).toMatch(/^1:5 warning: /);
  });

  it("stops a scene that would run forever", () => {
    const fns = Array.from({ length: 20 }, (_, i) => `fn f${i + 1}() = f${i}() + f${i}();`).join(" ");
    expect(messages(`fn f0() = sphere(); ${fns} out f20();`)).toContain("The scene takes more than 100000 loop steps and fn calls");
  });
});
