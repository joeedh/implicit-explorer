import type { Document } from "../core/document/document.js";
import {
  ImpCylinder, ImpExpr, ImpOutput, ImpPlane, ImpSetMaterial,
  ImpTransform, ImpUnion, ShdExpr,
} from "../graph/nodes/index.js";
import { add, addMaterial, emptyDocument, feed, finish } from "./builder.js";

/** A three-level Menger sponge with a candy gradient, hovering over a display stand. */
export function candyFractal(): Document {
  const doc = emptyDocument();
  const candy = addMaterial(doc, "Candy rainbow", { roughness: 0.28, metallic: 0.2 });
  const tint = add(candy.graph, new ShdExpr(), {
    script:
      "let t = smoothstep(-1.0, 1.0, Plocal.y + Plocal.x * 0.4);\n" +
      "let cool = mix(vec3(0.025, 0.7, 0.8), vec3(0.65, 0.035, 0.4), smoothstep(0.0, 0.6, t));\n" +
      "mix(cool, vec3(1.0, 0.58, 0.055), smoothstep(0.55, 1.0, t))",
  });
  feed(candy.graph, candy.surface, { baseColor: tint });
  const stand = addMaterial(doc, "Midnight enamel", {
    baseColor: [0.045, 0.065, 0.13], metallic: 0.45, roughness: 0.25,
  });
  const trim = addMaterial(doc, "Bubblegum trim", {
    baseColor: [0.9, 0.06, 0.3], metallic: 0.25, roughness: 0.3,
  });
  const floor = addMaterial(doc, "Lavender backdrop", {
    baseColor: [0.19, 0.16, 0.28], roughness: 0.8,
  });
  const g = doc.implicitGraph;

  // Each triangular fold is continuous and 1-Lipschitz. The median of its three
  // coordinates cuts three crossing tunnels; max combines the three scales.
  // Division by the fold frequency preserves a conservative distance bound.
  const lines = [
    "let b = abs(p) - vec3(1.0);",
    "let d0 = length(max(b, vec3(0.0))) + min(max(b.x, max(b.y, b.z)), 0.0);",
  ];
  for (let level = 0; level < 3; level++) {
    const s = `${3 ** level}.0`;
    lines.push(
      `let q${level} = abs(mod(p * ${s} + vec3(1.0), vec3(2.0)) - vec3(1.0));`,
      `let h${level} = min(max(q${level}.x, q${level}.y), min(max(q${level}.y, q${level}.z), max(q${level}.z, q${level}.x)));`,
      `let d${level + 1} = max(d${level}, (1.0 / 3.0 - h${level}) / ${s});`,
    );
  }
  const sponge = add(g, new ImpExpr(), { script: [...lines, "d3"].join("\n"), lipschitz: 1 });
  const painted = add(g, new ImpSetMaterial(), { shape: sponge, material: candy.material.id });
  const floating = add(g, new ImpTransform(), {
    shape: painted, scale: [0.85, 0.85, 0.85], rotate: [10, 15, 6], translate: [0, 0.18, 0],
  });
  const disk = add(g, new ImpCylinder(), { radius: 1.13, height: 0.1 });
  const base = add(g, new ImpTransform(), { shape: disk, translate: [0, -1.11, 0] });
  const basePaint = add(g, new ImpSetMaterial(), { shape: base, material: stand.material.id });
  const rim = add(g, new ImpCylinder(), { radius: 1.14, height: 0.018 });
  const rimPlaced = add(g, new ImpTransform(), { shape: rim, translate: [0, -1.08, 0] });
  const rimPaint = add(g, new ImpSetMaterial(), { shape: rimPlaced, material: trim.material.id });
  const plane = add(g, new ImpPlane(), { offset: -1.22 });
  const ground = add(g, new ImpSetMaterial(), { shape: plane, material: floor.material.id });
  const display = add(g, new ImpUnion(), { a: floating, b: basePaint });
  const withTrim = add(g, new ImpUnion(), { a: display, b: rimPaint });
  add(g, new ImpOutput(), { shape: add(g, new ImpUnion(), { a: withTrim, b: ground }) });

  doc.renderSettings.sunDirection.load([-0.6, 0.9, 0.7]);
  doc.renderSettings.sunAngle = 5;
  doc.renderSettings.skyColor.load([0.55, 0.65, 1]);
  doc.renderSettings.skyStrength = 0.65;
  doc.renderSettings.aoStrength = 1.3;
  return finish(doc);
}
