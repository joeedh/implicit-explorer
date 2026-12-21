/*
 * The elf sample: a bust in metres, about 0.45 m from crown to the bottom of the chest, for
 * a home view 1 m away, centered on the head. Skin scatters light over millimetres, so the thin ears glow when
 * the sun is behind them. Built for node only, like the other samples.
 */
import type { nodegraph } from "../pathux_core.js";
import type { Document } from "../core/document/document.js";
import { RenderMode } from "../core/document/render_enums.js";
import {
  ImpBox,
  ImpCapsule,
  ImpCylinder,
  ImpIntersect,
  ImpOutput,
  ImpPlane,
  ImpSetMaterial,
  ImpSmoothSubtract,
  ImpSmoothUnion,
  ImpSphere,
  ImpTransform,
  ImpUnion,
} from "../graph/nodes/index.js";
import { add, addMaterial, emptyDocument, finish } from "./builder.js";

type Node = nodegraph.Node;
type V3 = [number, number, number];

/** The bust faces the home view's camera, which stands at a yaw of -40 degrees. */
const FACE_CAMERA: V3 = [0, -40, 0];
/** The table's height, relative to the head's center. */
const TABLE = -0.27;

export function elf(): Document {
  const doc = emptyDocument();
  const s = doc.renderSettings;
  s.mode = RenderMode.PATH_TRACE;
  s.targetSamples = 512;
  s.maxBounces = 5;
  s.sunStrength = 4;
  s.sunAngle = 2;
  s.sunDirection[0] = 0.9;
  s.sunDirection[1] = 0.3;
  s.sunDirection[2] = 0.55;
  s.skyStrength = 0.9;
  s.homeDistance = 1;

  // Skin: mean free paths of millimetres, with red the furthest (diffusion profiles of skin).
  const skin = addMaterial(doc, "Skin", {
    baseColor: [0.86, 0.58, 0.47],
    roughness: 0.42,
    subsurface: 0.9,
    subsurfaceRadius: [0.01, 0.004, 0.0025],
  }).material.id;
  const lips = addMaterial(doc, "Lips", { baseColor: [0.62, 0.22, 0.26], roughness: 0.35, subsurface: 0.8, subsurfaceRadius: [0.006, 0.0025, 0.002] }).material.id;
  const hair = addMaterial(doc, "Hair", { baseColor: [0.78, 0.68, 0.42], roughness: 0.4 }).material.id;
  const white = addMaterial(doc, "Eyeball", { baseColor: [0.9, 0.9, 0.87], roughness: 0.12 }).material.id;
  const iris = addMaterial(doc, "Iris", { baseColor: [0.12, 0.5, 0.25], roughness: 0.15 }).material.id;
  const pupil = addMaterial(doc, "Pupil", { baseColor: [0.01, 0.01, 0.01], roughness: 0.1 }).material.id;
  const table = addMaterial(doc, "Table", { baseColor: [0.32, 0.22, 0.15], roughness: 0.6 }).material.id;
  const cloth = addMaterial(doc, "Tunic", { baseColor: [0.12, 0.3, 0.2], roughness: 0.8 }).material.id;
  const g = doc.implicitGraph;

  const at = (shape: Node, translate: V3, rotate: V3 = [0, 0, 0], scale: V3 = [1, 1, 1]) => add(g, new ImpTransform(), { shape, translate, rotate, scale });
  const ball = (radius: number, translate: V3) => at(add(g, new ImpSphere(), { radius }), translate);
  const join = (a: Node, b: Node, blend: number) => add(g, new ImpSmoothUnion(), { a, b, blend });
  const paint = (shape: Node, material: number) => add(g, new ImpSetMaterial(), { shape, material });
  const mirror = (make: (side: number) => Node): Node => add(g, new ImpUnion(), { a: make(1), b: make(-1) });

  // the face, built up from spheres, with the eye sockets cut out
  let head = join(ball(0.088, [0, 0.02, -0.006]), ball(0.062, [0, -0.04, 0.028]), 0.05);
  head = join(head, ball(0.028, [0, -0.088, 0.058]), 0.035);
  head = join(head, mirror((x) => ball(0.03, [0.045 * x, -0.02, 0.058])), 0.04);
  head = join(head, ball(0.02, [0, -0.02, 0.09]), 0.035);
  head = join(head, ball(0.014, [0, 0.0, 0.086]), 0.035);
  head = join(head, at(add(g, new ImpCapsule(), { height: 0.03, radius: 0.008 }), [0, 0.026, 0.08], [0, 0, 90]), 0.025);
  head = add(g, new ImpSmoothSubtract(), { a: head, b: mirror((x) => ball(0.0145, [0.034 * x, 0.004, 0.091])), blend: 0.01 });
  const neck = at(add(g, new ImpCylinder(), { radius: 0.043, height: 0.06 }), [0, -0.16, -0.012]);
  head = join(head, neck, 0.05);

  // Ears: a pointed leaf 12 cm long and 5 mm thick, two cylinders of radius 13.6 cm intersected
  // 12.2 cm apart. Rotated 125 degrees about X, then 30 about Z, its length points up, out and back.
  const disc = () => add(g, new ImpCylinder(), { radius: 0.1355, height: 0.0025, rounding: 0.002 });
  const leaf = add(g, new ImpIntersect(), { a: at(disc(), [0.1215, 0, 0]), b: at(disc(), [-0.1215, 0, 0]) });
  const ears = mirror((x) => at(leaf, [0.1 * x, 0.03, -0.04], [-125, 0, -30 * x]));
  const body = paint(join(head, ears, 0.012), skin);

  const mouth = paint(at(add(g, new ImpCapsule(), { height: 0.016, radius: 0.0065 }), [0, -0.058, 0.09], [0, 0, 90]), lips);
  const eyes = mirror((x) => paint(ball(0.0125, [0.034 * x, 0.004, 0.079]), white));
  const irises = mirror((x) => paint(ball(0.0068, [0.034 * x, 0.004, 0.0855]), iris));
  const pupils = mirror((x) => paint(ball(0.0035, [0.034 * x, 0.004, 0.0905]), pupil));

  const cap = add(g, new ImpSmoothSubtract(), { a: ball(0.1, [0, 0.025, -0.012]), b: ball(0.1, [0, -0.03, 0.06]), blend: 0.01 });
  const locks = mirror((x) => at(add(g, new ImpCapsule(), { height: 0.12, radius: 0.03 }), [0.062 * x, -0.12, -0.08], [8, 0, 6 * x]));
  const hairShape = paint(join(cap, locks, 0.03), hair);

  const shoulders = paint(at(add(g, new ImpBox(), { size: [0.15, 0.035, 0.07], rounding: 0.035 }), [0, -0.205, -0.01]), cloth);
  const chest = paint(at(add(g, new ImpBox(), { size: [0.13, 0.1, 0.065], rounding: 0.03 }), [0, -0.3, -0.01]), cloth);

  const parts: Node[] = [body, mouth, eyes, irises, pupils, hairShape, shoulders, chest];
  const bust = parts.reduce((a, b) => add(g, new ImpUnion(), { a, b }));
  const placed = at(bust, [0, 0, 0], FACE_CAMERA);
  const ground = paint(add(g, new ImpPlane(), { offset: TABLE }), table);
  add(g, new ImpOutput(), { shape: add(g, new ImpUnion(), { a: placed, b: ground }) });
  return finish(doc);
}
