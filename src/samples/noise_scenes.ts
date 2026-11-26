/*
 * The noise samples (plan 0009, Phase 3): one per family of kinds. Like scenes.ts, they're
 * composed for the default camera, which sees about 2.8 units across and 4.3 up at the origin.
 */
import { nodegraph } from "../pathux_core.js";
import type { Document } from "../core/document/document.js";
import {
  CellsKind,
  ImpBox,
  ImpDisplace,
  ImpRepeat,
  ImpTwist,
  ShdBump,
  ImpExpr,
  ImpOutput,
  ImpPlane,
  ImpRockDetail,
  ImpSetMaterial,
  ImpSmoothUnion,
  ImpSphere,
  ImpTransform,
  ImpUnion,
  NoiseKind,
  NoiseStyle,
  ShdExpr,
  TexCells,
  TexEroded,
  TexGabor,
  TexNoise,
  TexSparse,
  TexWarp,
} from "../graph/nodes/index.js";
import { add, addMaterial, emptyDocument, feed, finish, type Feed, type MaterialParts } from "./builder.js";

type Node = nodegraph.Node;
type Graph = nodegraph.Graph;

const FACE_CAMERA = [0, -40, 0] as const;

function paint(g: Graph, shape: Node, material: number): Node {
  return add(g, new ImpSetMaterial(), { shape, material });
}

function output(doc: Document, shape: Node): Document {
  add(doc.implicitGraph, new ImpOutput(), { shape });
  return finish(doc);
}

/** An Expression of named float inputs, giving a float or a color. */
function expr(g: Graph, Ctor: typeof ImpExpr | typeof ShdExpr, out: "float" | "color", script: string, inputs: Record<string, Feed>): Node {
  const e = add(g, new Ctor());
  e.applySpec(
    Object.keys(inputs).map((name) => ({ name, type: "float" })),
    out
  );
  feed(g, e, { script, ...inputs });
  return e;
}

/** Colors a material's surface by an Expression of its inputs. */
function colorBy(m: MaterialParts, script: string, inputs: Record<string, Feed>) {
  feed(m.graph, m.surface, { baseColor: expr(m.graph, ShdExpr, "color", script, inputs) });
}

/**
 * Hills from two lattice noises in the shape graph: ridged simplex for the crests and smooth
 * value noise for the rolling ground under them. Displace works out how steep they are.
 */
function terrain(): Document {
  const doc = emptyDocument();
  doc.renderSettings.sunDirection.load([-0.5, 0.45, 0.6]);
  const land = addMaterial(doc, "Land", { roughness: 0.85 });
  const tint = add(land.graph, new TexNoise(), { kind: NoiseKind.VALUE, scale: 3, detail: 3 });
  colorBy(land, "let h = Plocal.y + 0.15 * n;\nlet grass = mix(vec3(0.05, 0.09, 0.02), vec3(0.14, 0.11, 0.06), n);\nmix(grass, vec3(0.8, 0.82, 0.85), smoothstep(-0.25, -0.05, h))", {
    n: tint,
  });

  const g = doc.implicitGraph;
  const crests = add(g, new TexNoise(), { kind: NoiseKind.SIMPLEX, style: NoiseStyle.RIDGED, scale: 0.4, detail: 5, roughness: 0.5 });
  const rolling = add(g, new TexNoise(), { kind: NoiseKind.VALUE, scale: 0.2, detail: 2 });
  // a negative amount raises the ground
  const height = expr(g, ImpExpr, "float", "-(0.9 * c + 0.3 * r)", { c: crests, r: rolling });
  const ground = add(g, new ImpPlane(), { offset: -1.2 });
  const hills = add(g, new ImpDisplace(), { shape: ground, amount: height });
  return output(doc, paint(g, hills, land.material.id));
}

/**
 * Boulders with Rock Detail, on dried mud whose cracks come from Cells' cell edges. Rock Detail
 * stays a true distance, so it marches at full speed.
 */
function rocks(): Document {
  const doc = emptyDocument();
  doc.renderSettings.sunDirection.load([-0.6, 0.5, 0.5]);
  const stone = addMaterial(doc, "Stone", { roughness: 0.75 });
  const grain = add(stone.graph, new TexNoise(), { kind: NoiseKind.WAVELET, scale: 6, detail: 3 });
  colorBy(stone, "mix(vec3(0.1, 0.095, 0.09), vec3(0.26, 0.24, 0.21), n)", { n: grain });
  const mud = addMaterial(doc, "Mud", { roughness: 0.95 });
  const plates = add(mud.graph, new TexCells(), { scale: 3, randomness: 1 });
  colorBy(mud, "mix(vec3(0.2, 0.12, 0.06), vec3(0.3, 0.2, 0.11), id)", { id: [plates, "cell"] });

  const g = doc.implicitGraph;
  const big = add(g, new ImpTransform(), { shape: add(g, new ImpSphere(), { radius: 0.65 }), translate: [0.15, -0.75, -0.2], scale: [1.2, 0.8, 1] });
  const small = add(g, new ImpTransform(), { shape: add(g, new ImpSphere(), { radius: 0.35 }), translate: [-0.7, -1.0, 0.45] });
  const pebble = add(g, new ImpTransform(), { shape: add(g, new ImpSphere(), { radius: 0.18 }), translate: [0.75, -1.15, 0.6] });
  const pile = add(g, new ImpSmoothUnion(), { a: big, b: add(g, new ImpUnion(), { a: small, b: pebble }), blend: 0.1 });
  const boulders = add(g, new ImpRockDetail(), { shape: pile, scale: 3, octaves: 4, size: 0.8, band: 0.12, smoothness: 0.25 });

  // grooves where the plates meet: F2 − F1 is 0 on an edge
  const edges = add(g, new TexCells(), { kind: CellsKind.F2_MINUS_F1, scale: 3, randomness: 1 });
  const cracks = expr(g, ImpExpr, "float", "0.05 * (1.0 - smoothstep(0.0, 0.12, e))", { e: [edges, "distance"] });
  const ground = add(g, new ImpDisplace(), { shape: add(g, new ImpPlane(), { offset: -1.2 }), amount: cracks });
  const scene = add(g, new ImpSmoothUnion(), { a: paint(g, boulders, stone.material.id), b: paint(g, ground, mud.material.id), blend: 0.08 });
  return output(doc, add(g, new ImpTransform(), { shape: scene, rotate: FACE_CAMERA }));
}

/** Six spheres, each with a material made from a different noise. */
function patterns(): Document {
  const doc = emptyDocument();
  doc.renderSettings.sunDirection.load([-0.25, 0.7, 0.75]);
  const ids: number[] = [];

  const wood = addMaterial(doc, "Wood (Gabor)", { roughness: 0.5 });
  const grain = add(wood.graph, new TexGabor(), { scale: 3, frequency: 3, direction: [0, 1, 0.2], bandwidth: 1 });
  colorBy(wood, "mix(vec3(0.1, 0.04, 0.015), vec3(0.36, 0.18, 0.07), n)", { n: grain });
  ids.push(wood.material.id);

  const spots = addMaterial(doc, "Spots", { roughness: 0.35 });
  const dots = add(spots.graph, new TexSparse(), { scale: 5, impulses: 3 });
  colorBy(spots, "mix(vec3(0.7, 0.6, 0.4), vec3(0.03, 0.02, 0.02), smoothstep(0.6, 0.75, n))", { n: dots });
  ids.push(spots.material.id);

  const eroded = addMaterial(doc, "Eroded", { roughness: 0.8 });
  const land = add(eroded.graph, new TexEroded(), { scale: 3, detail: 6, erosion: 2 });
  colorBy(eroded, "mix(vec3(0.04, 0.08, 0.02), vec3(0.4, 0.32, 0.2), smoothstep(0.35, 0.7, n))", { n: land });
  ids.push(eroded.material.id);

  const tiles = addMaterial(doc, "Cells", { roughness: 0.3 });
  const cells = add(tiles.graph, new TexCells(), { scale: 4, randomness: 1 });
  const edge = add(tiles.graph, new TexCells(), { kind: CellsKind.F2_MINUS_F1, scale: 4, randomness: 1 });
  colorBy(tiles, "let c = vec3(0.05 + 0.5 * id, 0.1, 0.55 - 0.45 * id);\nmix(vec3(0.01), c, smoothstep(0.02, 0.06, e))", {
    id: [cells, "cell"],
    e: [edge, "distance"],
  });
  ids.push(tiles.material.id);

  const marble = addMaterial(doc, "Marble (wavelet)", { roughness: 0.15 });
  const veins = add(marble.graph, new TexNoise(), { kind: NoiseKind.WAVELET, style: NoiseStyle.TURBULENCE, scale: 2.5, detail: 5 });
  colorBy(marble, "mix(vec3(0.02, 0.02, 0.03), vec3(0.8, 0.79, 0.76), smoothstep(0.02, 0.3, n))", { n: veins });
  ids.push(marble.material.id);

  const swirl = addMaterial(doc, "Swirls (Warp)", { roughness: 0.4 });
  const warped = add(swirl.graph, new TexWarp(), { strength: 0.6, scale: 1.5, detail: 3 });
  const bands = add(swirl.graph, new TexNoise(), { vector: warped, scale: 3, detail: 2 });
  colorBy(swirl, "let s = 0.5 + 0.5 * sin(n * 25.0);\nmix(vec3(0.4, 0.05, 0.02), vec3(0.8, 0.5, 0.1), s)", { n: bands });
  ids.push(swirl.material.id);

  const ground = addMaterial(doc, "Ground", { baseColor: [0.4, 0.4, 0.42], roughness: 0.6 }).material.id;
  const g = doc.implicitGraph;
  const ball = add(g, new ImpSphere(), { radius: 0.5 });
  const balls = ids.map((id, i) => {
    const x = i % 2 === 0 ? -0.6 : 0.6;
    const y = [1.2, 0.05, -1.1][Math.floor(i / 2)];
    return add(g, new ImpTransform(), { shape: paint(g, ball, id), translate: [x, y, 0] });
  });
  const wall = paint(g, add(g, new ImpPlane(), { normal: [0, 0, 1], offset: -0.6 }), ground);
  const all = balls.reduce((a, b) => add(g, new ImpUnion(), { a, b }), wall);
  return output(doc, add(g, new ImpTransform(), { shape: all, rotate: FACE_CAMERA }));
}

/**
 * Bump maps (plan 0008). The stone is painted before its twist and its uneven scale, so its
 * noise follows the shape and the bump goes through the local point's Jacobian. The floor's
 * tiles are painted inside a Repeat, which makes a seam in the local point at every tile edge.
 */
function bumps(): Document {
  const doc = emptyDocument();
  doc.renderSettings.sunDirection.load([-0.55, 0.5, 0.65]);
  const bump = (m: MaterialParts, height: Feed, distance: number) => {
    const b = add(m.graph, new ShdBump(), { height, distance });
    feed(m.graph, m.surface, { normal: b });
  };

  const stone = addMaterial(doc, "Bumpy stone", { baseColor: [0.45, 0.42, 0.38], roughness: 0.6 });
  bump(stone, add(stone.graph, new TexNoise(), { scale: 7, detail: 4 }), 0.04);
  const brass = addMaterial(doc, "Hammered brass", { baseColor: [0.9, 0.7, 0.35], metallic: 1, roughness: 0.25 });
  bump(brass, [add(brass.graph, new TexCells(), { scale: 9, randomness: 1 }), "distance"], 0.015);
  const tiles = addMaterial(doc, "Tiles", { baseColor: [0.6, 0.6, 0.62], roughness: 0.4 });
  bump(tiles, add(tiles.graph, new TexNoise(), { kind: NoiseKind.SIMPLEX, scale: 10, detail: 3 }), 0.01);

  const g = doc.implicitGraph;
  const column = paint(g, add(g, new ImpBox(), { size: [0.3, 0.75, 0.3], rounding: 0.03 }), stone.material.id);
  const twisted = add(g, new ImpTwist(), { shape: column, angle: 60, reach: 0.5 });
  const stoneShape = add(g, new ImpTransform(), { shape: twisted, translate: [-0.5, -0.2, 0], scale: [1.3, 1, 0.8] });
  const ball = add(g, new ImpTransform(), { shape: paint(g, add(g, new ImpSphere(), { radius: 0.45 }), brass.material.id), translate: [0.55, -0.5, 0.1] });
  const tile = paint(g, add(g, new ImpBox(), { size: [0.23, 0.05, 0.23], rounding: 0.01 }), tiles.material.id);
  const floor = add(g, new ImpTransform(), {
    shape: add(g, new ImpRepeat(), { shape: tile, spacing: [0.5, 0, 0.5], count: [4, 0, 3], neighbors: false }),
    translate: [0, -1.0, 0],
    rotate: [0, 30, 0],
  });
  const all = add(g, new ImpUnion(), { a: floor, b: add(g, new ImpUnion(), { a: stoneShape, b: ball }) });
  return output(doc, all);
}

export const NOISE_BUILDERS: Record<string, () => Document> = { terrain, rocks, patterns, bumps };
