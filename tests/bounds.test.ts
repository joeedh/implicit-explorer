import { describe, expect, it } from "vitest";
import type { nodegraph } from "../src/pathux_core.js";
import type { Document } from "../src/core/document/document.js";
import { compileDocument } from "../src/graph/codegen/index.js";
import {
  ImpDisplace,
  ImpExpr,
  ImpOutput,
  ImpPlane,
  ImpPosition,
  ImpSphere,
  MathOp,
  MathOpKind,
  MathValue,
  NoiseKind,
  NoiseStyle,
  TexNoise,
  TexWarp,
  VecCompose,
  VecSplit,
} from "../src/graph/nodes/index.js";
import { basisSlope } from "../src/graph/nodes/noise/bounds.js";
// the CPU tool's plain JS reference, which the codegen copies
import { octaveBound } from "../tools/noise_bounds/octaves.mjs";
import { add, emptyDoc, errors, link } from "./helpers.js";

type Node = nodegraph.Node;
type Graph = nodegraph.Graph;

/** A plane displaced by what amount(g) returns, linked to the Displace's Amount. */
function displaced(amount: (g: Graph) => [Node, string]): { doc: Document; disp: ImpDisplace } {
  const doc = emptyDoc();
  const g = doc.implicitGraph;
  const disp = add(g, new ImpDisplace());
  link(g, add(g, new ImpPlane()), "shape", disp, "shape");
  const [src, key] = amount(g);
  link(g, src, key, disp, "amount");
  link(g, disp, "shape", add(g, new ImpOutput()), "shape");
  return { doc, disp };
}

/** The Displace's packed [L, M], or undefined when it fell back to Steepness. */
function tracked(doc: Document): number[] | undefined {
  const scene = compileDocument(doc);
  expect(errors(scene)).toEqual([]);
  return scene.slots.find((s) => s.node instanceof ImpDisplace && s.pack !== undefined)?.pack!();
}

function math(g: Graph, op: MathOpKind, a: [Node, string] | number, b: [Node, string] | number): MathOp {
  const n = add(g, new MathOp());
  n.props.op.setValue(op);
  for (const [k, v] of [
    ["a", a],
    ["b", b],
  ] as const) {
    if (typeof v === "number") {
      n.inputs[k].defaultProp.setValue(v as never);
    } else {
      link(g, v[0], v[1], n, k);
    }
  }
  return n;
}

/** Position's X: slope 1, magnitude unknown. */
function px(g: Graph): [Node, string] {
  const split = add(g, new VecSplit());
  link(g, add(g, new ImpPosition()), "position", split, "vector");
  return [split, "x"];
}

function noise(g: Graph, scale = 2): TexNoise {
  const n = add(g, new TexNoise());
  n.inputs.scale.defaultProp.setValue(scale as never);
  return n;
}

const ROUND = 1 + 1e-5;

describe("bounds", () => {
  it("a constant Amount moves the surface exactly", () => {
    const { doc } = displaced((g) => {
      const v = add(g, new MathValue());
      v.props.value.setValue(0.3);
      return [math(g, MathOpKind.MULTIPLY, [v, "value"], 2), "value"];
    });
    expect(tracked(doc)).toBeUndefined();
    const scene = compileDocument(doc);
    expect(scene.wgsl).not.toContain("steepness");
    expect(scene.wgsl).not.toMatch(/\/ \(1\.0 \+/);
    expect(scene.messages).toEqual([]);
  });

  it("a noise gives L and M, and the far side takes full steps", () => {
    const { doc } = displaced((g) => [noise(g, 3), "value"]);
    const [L, M] = tracked(doc)!;
    expect(L).toBeCloseTo(0.5 * 3 * basisSlope("gradient") * (4 / 3) * ROUND, 4);
    expect(M).toBeCloseTo(ROUND, 6);
    // the amount is evaluated only within M·(2 + L)/L of the surface
    const scene = compileDocument(doc);
    const slot = scene.slots.find((s) => s.node instanceof ImpDisplace && s.pack !== undefined)!;
    expect(slot.pack!()[2]).toBeCloseTo(((M * (2 + L)) / L) * ROUND, 4);
    expect(scene.wgsl).toMatch(/if \(abs\(t\d+\.d\) < params\[\d+\]\.z\) \{\s+let da\d+ = s_\d+\(p\);/);
  });

  it("matches the CPU tool's octave bound for every kind, style and setting", () => {
    const kinds = { [NoiseKind.GRADIENT]: "gradient", [NoiseKind.VALUE]: "value", [NoiseKind.SIMPLEX]: "simplex", [NoiseKind.WAVELET]: "wavelet" };
    for (const [kind, name] of Object.entries(kinds)) {
      for (const style of [NoiseStyle.FBM, NoiseStyle.RIDGED, NoiseStyle.TURBULENCE]) {
        for (const [scale, detail, rough, lac] of [
          [1, 1, 0.5, 2],
          [-4, 5.7, 0.8, 2.5],
          [0.5, 20, 3, 0.2],
        ]) {
          let n!: TexNoise;
          const { doc } = displaced((g) => {
            n = noise(g, scale);
            n.props.kind.setValue(Number(kind) as NoiseKind);
            n.props.style.setValue(style);
            n.inputs.detail.defaultProp.setValue(detail as never);
            n.inputs.roughness.defaultProp.setValue(rough as never);
            n.inputs.lacunarity.defaultProp.setValue(lac as never);
            return [n, "value"];
          });
          const want = octaveBound(name, style, scale, detail, rough, lac, basisSlope(name as "gradient"));
          expect(tracked(doc)![0] / ROUND, `${name} ${style} ${scale} ${detail}`).toBeCloseTo(want, 4);
        }
      }
    }
  });

  it("follows the Math rules", () => {
    const L = (amount: (g: Graph) => [Node, string]) => tracked(displaced(amount).doc);
    // 2·x + 0.5·noise: 2 + 0.5·Ln; no M, since x has none
    const ln = 0.5 * 2 * basisSlope("gradient") * (4 / 3);
    const sum = L((g) => [math(g, MathOpKind.ADD, [math(g, MathOpKind.MULTIPLY, px(g), 2), "value"], [math(g, MathOpKind.MULTIPLY, [noise(g), "value"], 0.5), "value"]), "value"]);
    expect(sum![0] / ROUND).toBeCloseTo(2 + 0.5 * ln, 4);
    expect(sum![1]).toBe(0);
    // noise · noise: Ma·Lb + Mb·La with M = 1
    const prod = L((g) => [math(g, MathOpKind.MULTIPLY, [noise(g), "value"], [noise(g), "value"]), "value"]);
    expect(prod![0] / ROUND).toBeCloseTo(2 * ln, 4);
    expect(prod![1] / ROUND).toBeCloseTo(1, 6);
    // a division by a constant scales both; by zero, the WGSL's 1e-30
    const div = L((g) => [math(g, MathOpKind.DIVIDE, [noise(g), "value"], -4), "value"]);
    expect(div![0] / ROUND).toBeCloseTo(ln / 4, 4);
    expect(div![1] / ROUND).toBeCloseTo(0.25, 6);
    expect(L((g) => [math(g, MathOpKind.DIVIDE, [noise(g), "value"], 0), "value"])![0]).toBeGreaterThan(1e30);
    // min of x and noise: the larger slope; Power of a varying value is unknown
    expect(L((g) => [math(g, MathOpKind.MIN, px(g), [noise(g), "value"]), "value"])![0] / ROUND).toBeCloseTo(ln, 4);
    expect(L((g) => [math(g, MathOpKind.POWER, [noise(g), "value"], 2), "value"])).toBeUndefined();
  });

  it("follows vectors through Combine, Separate and Warp", () => {
    // Combine XYZ(noise, x, 0) then back to its X: the vector's L is the norm of the parts'
    const { doc } = displaced((g) => {
      const c = add(g, new VecCompose());
      link(g, noise(g), "value", c, "x");
      const [s, k] = px(g);
      link(g, s, k, c, "y");
      const split = add(g, new VecSplit());
      link(g, c, "vector", split, "vector");
      return [split, "x"];
    });
    const ln = 0.5 * 2 * basisSlope("gradient") * (4 / 3);
    expect(tracked(doc)![0] / ROUND).toBeCloseTo(Math.hypot(ln, 1), 4);
    // a warped noise: Ln · (1 + Strength · √3 · Lwarp)
    const warped = displaced((g) => {
      const n = noise(g);
      link(g, add(g, new TexWarp()), "vector", n, "vector");
      return [n, "value"];
    });
    const lw = 2 * basisSlope("gradient") * (4 / 3);
    expect(tracked(warped.doc)![0] / ROUND).toBeCloseTo(ln * (1 + 0.25 * Math.sqrt(3) * lw), 4);
  });

  it("falls back to Steepness with a warning when the slope isn't known", () => {
    const { doc } = displaced((g) => {
      const e = add(g, new ImpExpr());
      e.applySpec([], "float");
      e.props.script.setValue("tan(p.x)");
      return [e, "result"];
    });
    expect(tracked(doc)).toBeUndefined();
    const scene = compileDocument(doc);
    expect(scene.wgsl).toMatch(/\/ \(1\.0 \+ max\(params\[\d+\]\.x, 0\.0\)\)/);
    expect(scene.messages.map((m) => m.message)).toEqual([expect.stringContaining("Steepness is used")]);
    // an Expression that doesn't read the point is constant
    const steady = displaced((g) => {
      const e = add(g, new ImpExpr());
      e.applySpec([], "float");
      e.props.script.setValue("0.25");
      return [e, "result"];
    });
    expect(compileDocument(steady.doc).messages).toEqual([]);
  });

  it("warns when a shape node gets a changing value it can't follow", () => {
    const doc = emptyDoc();
    const g = doc.implicitGraph;
    const sphere = add(g, new ImpSphere());
    link(g, sphere, "shape", add(g, new ImpOutput()), "shape");
    const v = add(g, new MathValue());
    link(g, v, "value", sphere, "radius");
    expect(compileDocument(doc).messages).toEqual([]);
    link(g, noise(g), "value", sphere, "radius");
    const msgs = compileDocument(doc).messages;
    expect(msgs.map((m) => [m.node, m.warning])).toEqual([[sphere, true]]);
    expect(msgs[0].message).toContain("Radius changes from point to point");
  });
});

describe("bounds follow the GPU's f32 arithmetic", () => {
  it("counts the octaves the GPU runs, and cancels as the GPU does", () => {
    const L = (setup: (g: Graph, n: TexNoise) => void) => {
      const { doc } = displaced((g) => {
        const n = noise(g, 1);
        n.props.style.setValue(NoiseStyle.RIDGED);
        n.inputs.roughness.defaultProp.setValue(1 as never);
        n.inputs.lacunarity.defaultProp.setValue(8 as never);
        setup(g, n);
        return [n, "value"];
      });
      return tracked(doc)![0] / ROUND;
    };
    const three = L((g, n) => n.inputs.detail.defaultProp.setValue(3 as never));
    // 2.99999999 is 3 in f32; 0.7 + 0.1 is 0.8 in f32, so times 10 is 8 octaves
    expect(L((g, n) => n.inputs.detail.defaultProp.setValue(2.99999999 as never)) / three).toBeGreaterThanOrEqual(1);
    const eight = L((g, n) => n.inputs.detail.defaultProp.setValue(8 as never));
    expect(L((g, n) => link(g, math(g, MathOpKind.MULTIPLY, [math(g, MathOpKind.ADD, 0.7, 0.1), "value"], 10), "value", n, "detail")) / eight).toBeGreaterThanOrEqual(1);
    // 1.0000000597 - 1 is 2^-23 in f32, not 5.97e-8; the bound also covers a fused GPU
    const scale = L((g, n) => link(g, math(g, MathOpKind.MULTIPLY, [math(g, MathOpKind.SUBTRACT, 1.0000000597, 1), "value"], 1e7), "value", n, "scale"));
    expect(scale / L((g, n) => n.inputs.scale.defaultProp.setValue(Math.fround(Math.fround(1.0000000597) - 1) * 1e7 as never))).toBeGreaterThanOrEqual(1);
    // a divisor that cancels to 0 in f32 is the WGSL's 1e-30
    const { doc } = displaced((g) => [math(g, MathOpKind.DIVIDE, [noise(g), "value"], [math(g, MathOpKind.SUBTRACT, 1.00000005, 1), "value"]), "value"]);
    expect(tracked(doc)![0]).toBeGreaterThanOrEqual(1e30);
  });
});

describe("expression bounds", () => {
  /** [L, M] of a float Expression of p linked to a Displace; undefined when it falls back. */
  const expr = (script: string) =>
    tracked(
      displaced((g) => {
        const e = add(g, new ImpExpr());
        e.applySpec([], "float");
        e.props.script.setValue(script);
        return [e, "result"];
      }).doc
    )?.map((v) => v / ROUND);

  it("follows the built-ins", () => {
    const cases: [string, number | undefined, number][] = [
      // script, L, M (0 when unknown)
      ["0.1 * sin(p.x * 4.0)", 0.4, 0.1],
      ["length(p) - 1.0", 1, 0],
      ["sin(p.x) * sin(p.y)", 2, 1],
      ["smoothstep(0.0, 2.0, p.y)", 0.75, 1],
      ["let q = p.xx; length(q)", Math.SQRT2, 0],
      ["clamp(p.x, -1.0, 1.0) * 0.5", 0.5, 0.5],
      ["dot(p, vec3(1.0, 2.0, 2.0)) / 3.0", 1, 0],
      ["exp(0.5 * sin(p.x))", 0.5 * Math.exp(0.5), Math.exp(0.5)],
      ["min(p.x, 2.0 * p.y)", 2, 0],
      ["mix(sin(p.x), 3.0, 0.25)", 0.75, 1.5],
      ["select(p.x, 2.0 * p.x, 1.0 > 0.0)", 2, 0],
      ["abs(-cos(p.z) + atan(p.x))", 2, 1 + Math.PI / 2],
      ["degrees(asin(0.5 * sin(p.x)))", ((180 / Math.PI) * 0.5) / Math.sqrt(0.75), 90],
    ];
    for (const [script, L, M] of cases) {
      const got = expr(script);
      expect(got, script).toBeDefined();
      expect(got![0], script).toBeCloseTo(L!, 4);
      expect(got![1], script).toBeCloseTo(M, 4);
    }
  });

  it("gives up on what jumps or has no bounded slope", () => {
    for (const script of ["floor(p.x)", "fract(p.y)", "sqrt(abs(p.x))", "log(p.x)", "tan(p.x)", "p.x % 2.0", "pow(p.x, 2.0)", "select(0.0, 1.0, p.x > 0.0)", "p.x / p.y", "normalize(p).x", "asin(p.x)"]) {
      expect(expr(script), script).toBeUndefined();
    }
    // a constant script needs no Steepness at all
    expect(expr("sin(2.0) * 3.0")).toBeUndefined();
  });

  it("covers what f32 and a fused multiply-add do on the GPU", () => {
    // f32's 123456789 % 7 is 8, and -483981688832 % 0.000366 is -32768
    expect(expr("sin(p.x) * (123456789.0 % 7.0)")![0]).toBeGreaterThanOrEqual(8);
    expect(expr("sin(p.x) * (-483981688832.0 % 0.0003663317475002259)")![0]).toBeGreaterThanOrEqual(32768);
    // fused, the divisor is 5.96e-8 rather than the 1.19e-7 the CPU rounds to
    expect(expr("sin(p.x) / (1.06884765625 * 1.2645263671875 - 1.3515859842300415)")![0]).toBeGreaterThanOrEqual(1.68e7);
  });
});
