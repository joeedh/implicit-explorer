/*
 * Builders for the sample files. They run in node only (tools/make_samples.mjs and the tests);
 * the app ships the files. Each is composed for the default camera, which sees about 2.8 units
 * across and 4.3 up at the origin, in a canvas that's taller than wide.
 */
import { nodegraph } from "../pathux_core.js";
import type { Document } from "../core/document/document.js";
import { GraphFamily } from "../core/document/families.js";
import { RenderMode } from "../core/document/render_enums.js";
import {
  ImpBend,
  ImpBox,
  ImpCapsule,
  ImpCylinder,
  ImpExpr,
  ImpOutput,
  ImpPlane,
  ImpRepeat,
  ImpSetMaterial,
  ImpSmoothIntersect,
  ImpSmoothSubtract,
  ImpSmoothUnion,
  ImpSphere,
  ImpSubtract,
  ImpTransform,
  ImpTwist,
  ImpUnion,
  MathOp,
  MathOpKind,
  MathValue,
  ShdEmission,
  ShdExpr,
  ShdMixSurface,
  ShdPrincipled,
  TexNoise,
  VecCompose,
} from "../graph/nodes/index.js";
import { SAMPLES } from "./list.js";
import { NOISE_BUILDERS } from "./noise_scenes.js";
import { candyFractal } from "./fractal_scene.js";
import { elf } from "./elf_scene.js";
import { add, addMaterial, emptyDocument, feed, finish, layout } from "./builder.js";
import { ScalarSocket, SdfSocket } from "../graph/sockets.js";

type Node = nodegraph.Node;
type Graph = nodegraph.Graph;

/** Turns a shape's +Z side to the default camera, which stands at a yaw of -40 degrees. */
const FACE_CAMERA = [0, -40, 0] as const;

/** Unions a list of shapes, in pairs, so the graph stays short. */
function unite(g: Graph, shapes: readonly Node[]): Node {
  if (shapes.length === 1) {
    return shapes[0];
  }
  const half = Math.ceil(shapes.length / 2);
  return add(g, new ImpUnion(), { a: unite(g, shapes.slice(0, half)), b: unite(g, shapes.slice(half)) });
}

function paint(g: Graph, shape: Node, material: number): Node {
  return add(g, new ImpSetMaterial(), { shape, material });
}

function output(doc: Document, shape: Node): Document {
  add(doc.implicitGraph, new ImpOutput(), { shape });
  return finish(doc);
}

function blend(): Document {
  const doc = emptyDocument();
  const clay = addMaterial(doc, "Clay", { baseColor: [0.75, 0.28, 0.12], roughness: 0.4 }).material.id;
  const inside = addMaterial(doc, "Cut", { baseColor: [0.85, 0.75, 0.55], roughness: 0.6 }).material.id;
  const ground = addMaterial(doc, "Ground", { baseColor: [0.5, 0.52, 0.55], roughness: 0.8 }).material.id;
  const g = doc.implicitGraph;

  const box = add(g, new ImpBox(), { size: [0.8, 0.8, 0.8] });
  const ball = add(g, new ImpSphere(), { radius: 1.05 });
  const body = paint(g, add(g, new ImpSmoothIntersect(), { a: box, b: ball, blend: 0.1 }), clay);

  const bar = add(g, new ImpCylinder(), { radius: 0.42, height: 1.5 });
  const across = add(g, new ImpTransform(), { shape: bar, rotate: [90, 0, 0] });
  const hole = paint(g, across, inside);
  const cut = add(g, new ImpSmoothSubtract(), { a: body, b: hole, blend: 0.12 });

  const drop = add(g, new ImpSphere(), { radius: 0.4 });
  const top = paint(g, add(g, new ImpTransform(), { shape: drop, translate: [0, 1.05, 0] }), clay);
  const withTop = add(g, new ImpSmoothUnion(), { a: cut, b: top, blend: 0.35 });

  const plane = paint(g, add(g, new ImpPlane(), { offset: -0.85 }), ground);
  return output(doc, add(g, new ImpSmoothUnion(), { a: withTop, b: plane, blend: 0.3 }));
}

function tower(): Document {
  const doc = emptyDocument();
  const stone = addMaterial(doc, "Stone", { baseColor: [0.72, 0.66, 0.56], roughness: 0.7 }).material.id;
  const glass = addMaterial(doc, "Windows", { baseColor: [0.06, 0.1, 0.16], roughness: 0.15 }).material.id;
  const ground = addMaterial(doc, "Ground", { baseColor: [0.32, 0.36, 0.3], roughness: 0.9 }).material.id;
  const g = doc.implicitGraph;

  const core = paint(g, add(g, new ImpBox(), { size: [0.4, 1.5, 0.4], rounding: 0.02 }), glass);
  const slab = add(g, new ImpBox(), { size: [0.48, 0.05, 0.48], rounding: 0.02 });
  const floors = add(g, new ImpRepeat(), { shape: slab, spacing: [0, 0.25, 0], count: [0, 6, 0], neighbors: false });
  const building = unite(g, [core, paint(g, floors, stone)]);
  const twisted = add(g, new ImpTwist(), { shape: building, angle: 35, reach: 0.7 });

  // Bend works along X, so the tower lies down for it
  const lying = add(g, new ImpTransform(), { shape: twisted, rotate: [0, 0, -90] });
  const bent = add(g, new ImpBend(), { shape: lying, angle: 9, reach: 1.9 });
  const standing = add(g, new ImpTransform(), { shape: bent, rotate: [0, 0, 90] });
  const plane = paint(g, add(g, new ImpPlane(), { offset: -1.5 }), ground);
  return output(doc, unite(g, [standing, plane]));
}

function colonnade(): Document {
  const doc = emptyDocument();
  // Scene units are metres: a small temple 9.75 m wide and 5.75 m tall, with 0.7 m columns.
  // Marble scatters light over about a centimetre (Jensen et al. 2001 measure a mean free path of
  // 0.3 to 0.5 mm and an albedo of 0.999, which diffuses over about 8 mm), and red the furthest.
  const marble = addMaterial(doc, "Marble", {
    baseColor: [0.85, 0.83, 0.78],
    roughness: 0.3,
    subsurface: 1,
    subsurfaceRadius: [0.012, 0.009, 0.006],
  }).material.id;
  const ground = addMaterial(doc, "Ground", { baseColor: [0.45, 0.38, 0.28], roughness: 0.9 }).material.id;
  const g = doc.implicitGraph;

  const shaft = add(g, new ImpCylinder(), { radius: 0.14, height: 0.8 });
  const block = add(g, new ImpBox(), { size: [0.21, 0.07, 0.21], rounding: 0.02 });
  const foot = add(g, new ImpTransform(), { shape: block, translate: [0, -0.8, 0] });
  const head = add(g, new ImpTransform(), { shape: block, translate: [0, 0.8, 0] });
  const column = unite(g, [shaft, foot, head]);
  const columns = add(g, new ImpRepeat(), { shape: column, spacing: [0.7, 0, 0.8], count: [2, 0, 1], neighbors: false });

  const roofBox = add(g, new ImpBox(), { size: [1.75, 0.12, 1.15], rounding: 0.02 });
  const roof = add(g, new ImpTransform(), { shape: roofBox, translate: [0, 0.99, 0] });
  const stepBox = add(g, new ImpBox(), { size: [1.8, 0.08, 1.2] });
  const step = add(g, new ImpTransform(), { shape: stepBox, translate: [0, -0.95, 0] });
  const lowBox = add(g, new ImpBox(), { size: [1.95, 0.08, 1.35] });
  const low = add(g, new ImpTransform(), { shape: lowBox, translate: [0, -1.11, 0] });
  const temple = paint(g, unite(g, [columns, roof, step, low]), marble);
  // modelled at 0.4 m a unit, then scaled up
  const placed = add(g, new ImpTransform(), { shape: temple, rotate: [0, -75, 0], scale: [2.5, 2.5, 2.5] });
  const plane = paint(g, add(g, new ImpPlane(), { offset: -2.975 }), ground);
  doc.renderSettings.homeDistance = 29;
  doc.renderSettings.homeTarget[1] = 0.5;
  return output(doc, unite(g, [placed, plane]));
}

function gyroid(): Document {
  const doc = emptyDocument();
  const shell = addMaterial(doc, "Shell", { roughness: 0.35 });
  const tint = add(shell.graph, new ShdExpr(), {
    script: "let r = length(Plocal) / 1.25;\nmix(vec3(0.9, 0.35, 0.15), vec3(0.1, 0.35, 0.6), smoothstep(0.35, 1.0, r))",
  });
  feed(shell.graph, shell.surface, { baseColor: tint });
  const g = doc.implicitGraph;

  // Its gradient is at most sqrt(3) long
  const expr = add(g, new ImpExpr(), {
    script:
      "let q = p * cells;\n" +
      "let wave = dot(sin(q), cos(q.yzx)) / cells;\n" +
      "max(abs(wave) - thickness, length(p) - 1.25)",
    lipschitz: 1.75,
  });
  expr.applySpec(
    [
      { name: "cells", type: "float" },
      { name: "thickness", type: "float" },
    ],
    "sdf"
  );
  feed(g, expr, { cells: 5, thickness: 0.05 });
  return output(doc, paint(g, expr, shell.material.id));
}

function materials(): Document {
  const doc = emptyDocument();
  // from the camera's side, since the spheres face it
  doc.renderSettings.sunDirection.load([-0.25, 0.7, 0.75]);
  const ids: number[] = [];

  ids.push(addMaterial(doc, "Gold", { baseColor: [0.95, 0.68, 0.3], roughness: 0.18, metallic: 1 }).material.id);
  ids.push(addMaterial(doc, "Red plastic", { baseColor: [0.7, 0.04, 0.03], roughness: 0.22 }).material.id);

  const worn = addMaterial(doc, "Worn steel", { baseColor: [0.6, 0.62, 0.65], metallic: 1 });
  const scratches = add(worn.graph, new TexNoise(), { scale: 9, detail: 4, roughness: 0.6 });
  const rough = add(worn.graph, new MathOp(), { op: MathOpKind.MULTIPLY, a: scratches, b: 0.8 });
  feed(worn.graph, worn.surface, { roughness: rough });
  ids.push(worn.material.id);

  const marble = addMaterial(doc, "Marble", { roughness: 0.25 });
  const cloud = add(marble.graph, new TexNoise(), { scale: 2.2, detail: 5, roughness: 0.55 });
  const veins = add(marble.graph, new ShdExpr());
  veins.applySpec([{ name: "n", type: "float" }], "color");
  feed(marble.graph, veins, {
    script: "let v = abs(sin(Plocal.x * 7.0 + n * 14.0));\nmix(vec3(0.16, 0.17, 0.2), vec3(0.88, 0.87, 0.84), pow(v, 0.35))",
    n: cloud,
  });
  feed(marble.graph, marble.surface, { baseColor: veins });
  ids.push(marble.material.id);

  const rust = addMaterial(doc, "Rust on paint", { baseColor: [0.05, 0.22, 0.26], roughness: 0.3 });
  const flakes = add(rust.graph, new ShdPrincipled(), { baseColor: [0.36, 0.13, 0.05], roughness: 0.95 });
  const spots = add(rust.graph, new TexNoise(), { scale: 4, detail: 5 });
  const edge = add(rust.graph, new ShdExpr());
  edge.applySpec([{ name: "n", type: "float" }], "float");
  feed(rust.graph, edge, { script: "smoothstep(0.48, 0.56, n)", n: spots });
  const mixed = add(rust.graph, new ShdMixSurface(), { a: rust.surface, b: flakes, factor: edge });
  feed(rust.graph, rust.output, { surface: mixed });
  ids.push(rust.material.id);

  const glow = addMaterial(doc, "Glow");
  const light = add(glow.graph, new ShdEmission(), { color: [1.0, 0.55, 0.2], strength: 2.5 });
  feed(glow.graph, glow.output, { surface: light });
  glow.graph.remove(glow.surface);
  ids.push(glow.material.id);

  const ground = addMaterial(doc, "Ground", { baseColor: [0.4, 0.4, 0.42], roughness: 0.6 }).material.id;

  const g = doc.implicitGraph;
  const ball = add(g, new ImpSphere(), { radius: 0.5 });
  const balls = ids.map((id, i) => {
    const x = i % 2 === 0 ? -0.6 : 0.6;
    const y = [1.2, 0.05, -1.1][Math.floor(i / 2)];
    return add(g, new ImpTransform(), { shape: paint(g, ball, id), translate: [x, y, 0] });
  });
  const wall = add(g, new ImpPlane(), { normal: [0, 0, 1], offset: -0.6 });
  const all = unite(g, [...balls, paint(g, wall, ground)]);
  return output(doc, add(g, new ImpTransform(), { shape: all, rotate: FACE_CAMERA }));
}

function room(): Document {
  const doc = emptyDocument();
  const s = doc.renderSettings;
  s.mode = RenderMode.PATH_TRACE;
  s.targetSamples = 512;
  s.maxBounces = 6;
  s.sunStrength = 0;
  s.skyStrength = 0.1;

  const plaster = addMaterial(doc, "Plaster", { baseColor: [0.78, 0.76, 0.72], roughness: 0.9 }).material.id;
  const warm = addMaterial(doc, "Orange wall", { baseColor: [0.8, 0.3, 0.06], roughness: 0.9 }).material.id;
  const cool = addMaterial(doc, "Blue wall", { baseColor: [0.06, 0.22, 0.6], roughness: 0.9 }).material.id;
  const metal = addMaterial(doc, "Metal", { baseColor: [0.9, 0.88, 0.85], roughness: 0.12, metallic: 1 }).material.id;
  const light = addMaterial(doc, "Ceiling");
  feed(light.graph, light.output, {
    surface: add(light.graph, new ShdEmission(), { color: [1.0, 0.93, 0.82], strength: 3 }),
  });
  light.graph.remove(light.surface);

  const g = doc.implicitGraph;
  const slab = (size: number[], translate: number[], material: number) =>
    paint(g, add(g, new ImpTransform(), { shape: add(g, new ImpBox(), { size }), translate }), material);
  const parts: Node[] = [
    slab([1.3, 0.05, 1.3], [0, -1.35, 0], plaster),
    slab([1.3, 0.05, 1.3], [0, 1.35, 0], light.material.id),
    slab([1.3, 1.4, 0.05], [0, 0, -1.35], plaster),
    slab([0.05, 1.4, 1.35], [-1.35, 0, 0], warm),
    slab([0.05, 1.4, 1.35], [1.35, 0, 0], cool),
  ];
  const ball = add(g, new ImpSphere(), { radius: 0.5 });
  parts.push(paint(g, add(g, new ImpTransform(), { shape: ball, translate: [0.5, -0.8, 0.2] }), metal));
  const block = add(g, new ImpBox(), { size: [0.38, 0.75, 0.38], rounding: 0.03 });
  const window = add(g, new ImpCylinder(), { radius: 0.22, height: 1, rounding: 0.02 });
  const through = add(g, new ImpTransform(), { shape: window, translate: [0, 0.25, 0], rotate: [90, 0, 0] });
  const pierced = add(g, new ImpSubtract(), { a: block, b: through });
  parts.push(paint(g, add(g, new ImpTransform(), { shape: pierced, translate: [-0.5, -0.55, -0.4], rotate: [0, 25, 0] }), plaster));
  return output(doc, add(g, new ImpTransform(), { shape: unite(g, parts), rotate: FACE_CAMERA }));
}

/** Wax, jade and skin, lit from the side so that light shows through the thin parts. */
function subsurface(): Document {
  const doc = emptyDocument();
  const s = doc.renderSettings;
  s.mode = RenderMode.PATH_TRACE;
  s.targetSamples = 256;
  s.maxBounces = 4;
  s.sunStrength = 5;
  s.sunDirection[0] = -0.75;
  s.sunDirection[1] = 0.45;
  s.sunDirection[2] = -0.3;
  s.skyStrength = 0.25;

  const wax = addMaterial(doc, "Wax", { baseColor: [0.92, 0.72, 0.42], roughness: 0.35, subsurface: 1, subsurfaceRadius: [0.3, 0.2, 0.12] }).material.id;
  const jade = addMaterial(doc, "Jade", { baseColor: [0.3, 0.72, 0.46], roughness: 0.15, subsurface: 1, subsurfaceRadius: [0.1, 0.14, 0.12] }).material.id;
  const skin = addMaterial(doc, "Skin", { baseColor: [0.86, 0.5, 0.4], roughness: 0.45, subsurface: 0.85, subsurfaceRadius: [0.5, 0.2, 0.1] }).material.id;
  const ground = addMaterial(doc, "Ground", { baseColor: [0.3, 0.3, 0.33], roughness: 0.85 }).material.id;
  const g = doc.implicitGraph;

  const ball = (radius: number, at: number[], material: number) =>
    paint(g, add(g, new ImpTransform(), { shape: add(g, new ImpSphere(), { radius }), translate: at }), material);
  const ear = add(g, new ImpTransform(), { shape: add(g, new ImpBox(), { size: [0.5, 0.5, 0.06], rounding: 0.05 }), translate: [0, 0.8, 0], rotate: [0, 0, 20] });
  const parts: Node[] = [
    ball(0.55, [-0.7, -0.3, 0], wax),
    ball(0.55, [0.7, -0.3, 0], jade),
    paint(g, ear, skin),
    paint(g, add(g, new ImpPlane(), { offset: -0.85 }), ground),
  ];
  return output(doc, add(g, new ImpTransform(), { shape: unite(g, parts), rotate: FACE_CAMERA }));
}

/** A mushroom of adjustable height and cap size, standing on the origin. */
function mushroomGroup(doc: Document, stemMaterial: number, capMaterial: number) {
  const ref = "mushroom";
  const def = new nodegraph.GroupDef();
  const g = def.subgraph;
  const height = def.declareInput("height", new ScalarSocket("in", { uiName: "Height", description: "Height of the stem" }, 0.8));
  const cap = def.declareInput("cap", new ScalarSocket("in", { uiName: "Cap", description: "Radius of the cap" }, 0.4));

  const half = add(g, new MathOp(), { op: MathOpKind.MULTIPLY, b: 0.5 });
  g.connect(height, half.inputs.a);
  const stem = add(g, new ImpCapsule(), { height: half, radius: 0.1 });
  const stemAt = add(g, new VecCompose(), { y: half });
  const stemUp = paint(g, add(g, new ImpTransform(), { shape: stem, translate: stemAt }), stemMaterial);

  const ball = add(g, new ImpSphere());
  g.connect(cap, ball.inputs.radius);
  const below = add(g, new ImpPlane(), { offset: -0.05 });
  const dome = add(g, new ImpSmoothSubtract(), { a: ball, b: below, blend: 0.08 });
  const domeAt = add(g, new VecCompose());
  g.connect(height, domeAt.inputs.y);
  const capPaint = add(g, new ImpSetMaterial(), {
    shape: add(g, new ImpTransform(), { shape: dome, translate: domeAt }),
    material: capMaterial,
  });
  const whole = add(g, new ImpSmoothUnion(), { a: stemUp, b: capPaint, blend: 0.06 });

  const out = def.declareOutput("shape", new SdfSocket("out", { uiName: "Shape", description: "The mushroom" }));
  g.connect(whole.outputs.shape, out);
  nodegraph.exposeEntry(def, { kind: "prop", nodeId: capPaint.id, propKey: "material", label: "Cap material" });
  layout(g);
  doc.groups.save(ref, GraphFamily.IMPLICIT, def);

  return (graph: Graph, feeds: { height: number | Node; cap: number; material: number }) => {
    const node = add(graph, new nodegraph.GroupNode());
    node.setDefinition(ref, def);
    node.syncToDefinition();
    feed(graph, node, { height: feeds.height, cap: feeds.cap });
    if (feeds.material !== capMaterial) {
      node.subgraph.nodeIdMap.get(capPaint.id)!.props.material.setValue(feeds.material as never);
    }
    return node;
  };
}

function groups(): Document {
  const doc = emptyDocument();
  const stem = addMaterial(doc, "Stem", { baseColor: [0.85, 0.8, 0.68], roughness: 0.7 }).material.id;
  const red = addMaterial(doc, "Red cap", { baseColor: [0.68, 0.06, 0.04], roughness: 0.3 }).material.id;
  const brown = addMaterial(doc, "Brown cap", { baseColor: [0.36, 0.2, 0.09], roughness: 0.5 }).material.id;
  const moss = addMaterial(doc, "Moss", { baseColor: [0.14, 0.24, 0.07], roughness: 1 }).material.id;
  const g = doc.implicitGraph;

  const mushroom = mushroomGroup(doc, stem, red);
  // an instance's input can be linked like any other
  const tall = add(g, new MathValue(), { value: 1.5 });
  const placed = [
    { node: mushroom(g, { height: tall, cap: 0.62, material: red }), at: [0.15, 0, -0.35], tilt: [0, 0, 4] },
    { node: mushroom(g, { height: 0.75, cap: 0.42, material: brown }), at: [-0.65, 0, 0.4], tilt: [0, 0, 12] },
    { node: mushroom(g, { height: 0.5, cap: 0.3, material: red }), at: [0.6, 0, 0.55], tilt: [0, 0, -10] },
  ].map((m) => add(g, new ImpTransform(), { shape: m.node, translate: [m.at[0], m.at[1] - 1, m.at[2]], rotate: m.tilt }));
  const all = unite(g, placed);
  const ground = paint(g, add(g, new ImpPlane(), { offset: -1 }), moss);
  const planted = add(g, new ImpSmoothUnion(), { a: all, b: ground, blend: 0.12 });
  return output(doc, add(g, new ImpTransform(), { shape: planted, rotate: FACE_CAMERA }));
}

const BUILDERS: Record<string, () => Document> = { blend, tower, colonnade, gyroid, materials, room, groups, subsurface, elf, fractal: candyFractal, ...NOISE_BUILDERS };

/** Builds one sample's document. */
export async function buildSample(name: string): Promise<Document> {
  const doc = BUILDERS[name]();
  await doc.resolveGroups();
  return doc;
}

/** Every sample in the menu, built. */
export async function buildSamples(): Promise<{ name: string; document: Document }[]> {
  return Promise.all(SAMPLES.map(async ({ name }) => ({ name, document: await buildSample(name) })));
}
