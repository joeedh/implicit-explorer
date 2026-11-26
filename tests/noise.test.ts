import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { readFile } from "../src/core/file/file_format.js";
import { GraphFamily } from "../src/core/document/families.js";
import { familyAllows, nodeFamilyOf } from "../src/graph/base.js";
import { compileDocument } from "../src/graph/codegen/index.js";
import {
  ImpDisplace,
  ImpOutput,
  ImpPlane,
  ImpRockDetail,
  NoiseKind,
  NoiseStyle,
  TexCells,
  TexEroded,
  TexGabor,
  TexNoise,
  TexSparse,
  TexWarp,
} from "../src/graph/nodes/index.js";
import { add, emptyDoc, errors, link } from "./helpers.js";

function loadFixture(name: string) {
  return readFile(fs.readFileSync(new URL(`./fixtures/${name}.implicit`, import.meta.url))).document!;
}

describe("noise", () => {
  it("an old file's Noise nodes compile as before, and can pick the new kinds", () => {
    const doc = loadFixture("materials");
    const before = compileDocument(doc).wgsl;
    const noises = doc.materials.flatMap((m) => m.graph.nodes.filter((n): n is TexNoise => n instanceof TexNoise));
    expect(noises.length).toBeGreaterThan(0);
    expect(compileDocument(loadFixture("materials")).wgsl).toBe(before);

    const kind = noises[0].props.kind;
    expect(Object.values((kind as unknown as { values: Record<string, number> }).values)).toContain(NoiseKind.SIMPLEX);
    kind.setValue(NoiseKind.SIMPLEX);
    expect(kind.getValue()).toBe(NoiseKind.SIMPLEX);
    expect(compileDocument(doc).wgsl).toContain("nb_simplex");
    expect(noises[0].props.style.getValue()).toBe(NoiseStyle.FBM);
  });

  it("the shading-only kinds stay out of the shape graph", () => {
    for (const cls of [TexNoise, TexCells, TexWarp]) {
      expect(familyAllows(nodeFamilyOf(cls), GraphFamily.IMPLICIT)).toBe(true);
    }
    for (const cls of [TexGabor, TexSparse, TexEroded]) {
      expect(familyAllows(nodeFamilyOf(cls), GraphFamily.IMPLICIT)).toBe(false);
      expect(familyAllows(nodeFamilyOf(cls), GraphFamily.SHADER)).toBe(true);
    }
    expect(familyAllows(nodeFamilyOf(ImpRockDetail), GraphFamily.SHADER)).toBe(false);
  });

  it("every kind and style compiles in a material", () => {
    for (const kind of [NoiseKind.GRADIENT, NoiseKind.VALUE, NoiseKind.SIMPLEX]) {
      for (const style of [NoiseStyle.FBM, NoiseStyle.RIDGED, NoiseStyle.TURBULENCE]) {
        const doc = emptyDoc();
        const g = doc.materials[0].graph;
        const n = add(g, new TexNoise());
        n.props.kind.setValue(kind);
        n.props.style.setValue(style);
        const surf = g.nodes.find((x) => x.def.typeName === "ShdPrincipled")!;
        link(g, n, "value", surf, "roughness");
        expect(errors(compileDocument(doc)), `${kind} ${style}`).toEqual([]);
      }
    }
    for (const cls of [TexCells, TexGabor, TexSparse, TexEroded]) {
      const doc = emptyDoc();
      const g = doc.materials[0].graph;
      const n = add(g, new cls());
      const surf = g.nodes.find((x) => x.def.typeName === "ShdPrincipled")!;
      link(g, n, Object.keys(n.outputs)[0], surf, "roughness");
      expect(errors(compileDocument(doc)), cls.name).toEqual([]);
    }
  });

  it("noise drives a shape: Displace by Noise of a warped point, and Rock Detail", () => {
    const doc = emptyDoc();
    const g = doc.implicitGraph;
    for (const n of [...g.nodes]) {
      g.remove(n);
    }
    const warp = add(g, new TexWarp());
    const noise = add(g, new TexNoise());
    link(g, warp, "vector", noise, "vector");
    const disp = add(g, new ImpDisplace());
    link(g, add(g, new ImpPlane()), "shape", disp, "shape");
    link(g, noise, "value", disp, "amount");
    const rock = add(g, new ImpRockDetail());
    link(g, disp, "shape", rock, "shape");
    link(g, rock, "shape", add(g, new ImpOutput()), "shape");
    const scene = compileDocument(doc);
    expect(errors(scene)).toEqual([]);
    expect(scene.wgsl).toContain("sdf_rock");
    // the shape graph samples its own point, not a shading input
    expect(scene.wgsl).not.toMatch(/fn sdf_root[^]*si\.Plocal/);
  });
});
