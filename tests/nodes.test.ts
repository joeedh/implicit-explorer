import { describe, expect, it } from "vitest";
import { nodegraph } from "../src/pathux_core.js";
import type { Document } from "../src/core/document/document.js";
import { compileDocument } from "../src/graph/codegen/index.js";
import { BASIS_SLOPE } from "../src/graph/nodes/noise/lattice.js";
import { WAVELET_GRADIENT_BOUND } from "../src/graph/nodes/noise/wavelet_bound.js";
import { WAVELET_SCALE } from "../src/graph/nodes/noise/wavelet.js";
import {
  CellsKind,
  ImpRockDetail,
  NoiseKind,
  NoiseStyle,
  TexCells,
  TexNoise,
  TexWarp,
  ImpBend,
  ImpBox,
  ImpCapsule,
  ImpCylinder,
  ImpDisplace,
  ImpExpr,
  ImpIntersect,
  ImpMirror,
  ImpOutput,
  ImpPlane,
  ImpRepeat,
  ImpSmoothIntersect,
  ImpSmoothSubtract,
  ImpSmoothUnion,
  ImpSphere,
  ImpSubtract,
  ImpTorus,
  ImpTransform,
  ImpTwist,
  ImpUnion,
  packRepeat,
} from "../src/graph/nodes/index.js";
import { add, emptyDoc, errors, golden, link, params } from "./helpers.js";

type Node = nodegraph.Node;
type NodeCtor = new () => Node;

/** A document whose Output shows the shape `build` returns, given the graph. */
function scene(build: (g: nodegraph.Graph) => Node): Document {
  const doc = emptyDoc();
  const g = doc.implicitGraph;
  const out = add(g, new ImpOutput());
  link(g, build(g), "shape", out, "shape");
  return doc;
}

function shape(g: nodegraph.Graph, Ctor: NodeCtor, inputs: Record<string, unknown> = {}): Node {
  const n = add(g, new Ctor());
  for (const [k, v] of Object.entries(inputs)) {
    n.inputs[k].defaultProp.setValue(v as never);
  }
  return n;
}

function wrap(g: nodegraph.Graph, Ctor: NodeCtor, child: Node, key = "shape"): Node {
  const n = add(g, new Ctor());
  link(g, child, "shape", n, key);
  return n;
}

function combine(g: nodegraph.Graph, Ctor: NodeCtor, a: Node, b: Node): Node {
  const n = add(g, new Ctor());
  link(g, a, "shape", n, "a");
  link(g, b, "shape", n, "b");
  return n;
}

function moved(g: nodegraph.Graph, child: Node, t: number[], rotate = [0, 0, 0], scale = [1, 1, 1]): Node {
  const xf = wrap(g, ImpTransform as unknown as NodeCtor, child);
  xf.inputs.translate.defaultProp.setValue(t as never);
  xf.props.rotate.setValue(rotate as never);
  xf.props.scale.setValue(scale as never);
  return xf;
}

const C = <T>(c: T) => c as unknown as NodeCtor;

function compiled(doc: Document) {
  const s = compileDocument(doc);
  expect(errors(s)).toEqual([]);
  return s;
}

/** Displace of a sphere by Expressions of p, with Steepness 0, so only the tracked bound keeps them safe. */
function exprDisplaceCases(scripts: Record<string, string>) {
  const out: typeof LIP_CASES = {};
  for (const [name, script] of Object.entries(scripts)) {
    out[`displace_${name}`] = {
      box: 2,
      limit: 1,
      build: (g) => {
        const d = wrap(g, C(ImpDisplace), shape(g, C(ImpSphere)));
        const e = add(g, new ImpExpr());
        e.applySpec([], "float");
        e.props.script.setValue(script);
        d.props.steepness.setValue(0 as never);
        link(g, e, "result", d, "amount");
        return d;
      },
    };
  }
  return out;
}

/** The slope bound each noise Displace scene expects the codegen to track. */
const TRACKED: Record<string, number> = {};

/**
 * One small scene per node, for tools/lipschitz_check.mjs. The header holds the half size
 * of the box to sample, the largest Lipschitz value the node may show, and the params.
 */
const LIP_CASES: Record<string, { box: number; limit: number; build: (g: nodegraph.Graph) => Node }> = {
  sphere: { box: 2, limit: 1, build: (g) => shape(g, C(ImpSphere), { radius: 0.8 }) },
  box: { box: 2, limit: 1, build: (g) => shape(g, C(ImpBox), { size: [0.8, 0.5, 0.3], rounding: 0.1 }) },
  torus: { box: 2, limit: 1, build: (g) => shape(g, C(ImpTorus), { major: 0.8, minor: 0.2 }) },
  cylinder: { box: 2, limit: 1, build: (g) => shape(g, C(ImpCylinder), { radius: 0.5, height: 0.8, rounding: 0.1 }) },
  capsule: { box: 2, limit: 1, build: (g) => shape(g, C(ImpCapsule), { height: 0.6, radius: 0.3 }) },
  plane: { box: 2, limit: 1, build: (g) => shape(g, C(ImpPlane), { normal: [0.3, 1, -0.2], offset: 0.1 }) },
  union: { box: 2, limit: 1, build: (g) => combine(g, C(ImpUnion), shape(g, C(ImpSphere), { radius: 0.6 }), moved(g, shape(g, C(ImpBox)), [0.7, 0, 0])) },
  intersect: { box: 2, limit: 1, build: (g) => combine(g, C(ImpIntersect), shape(g, C(ImpSphere)), moved(g, shape(g, C(ImpBox)), [0.7, 0, 0])) },
  subtract: { box: 2, limit: 1, build: (g) => combine(g, C(ImpSubtract), shape(g, C(ImpBox)), moved(g, shape(g, C(ImpSphere)), [0.8, 0.5, 0])) },
  smooth_union: {
    box: 2,
    limit: 1,
    build: (g) => combine(g, C(ImpSmoothUnion), shape(g, C(ImpSphere), { radius: 0.6 }), moved(g, shape(g, C(ImpBox)), [0.7, 0, 0])),
  },
  smooth_intersect: {
    box: 2,
    limit: 1,
    build: (g) => combine(g, C(ImpSmoothIntersect), shape(g, C(ImpSphere)), moved(g, shape(g, C(ImpBox)), [0.7, 0, 0])),
  },
  smooth_subtract: {
    box: 2,
    limit: 1,
    build: (g) => combine(g, C(ImpSmoothSubtract), shape(g, C(ImpBox)), moved(g, shape(g, C(ImpSphere)), [0.8, 0.5, 0])),
  },
  transform: { box: 3, limit: 1, build: (g) => moved(g, shape(g, C(ImpBox)), [0.3, -0.2, 0.1], [30, 45, 10], [2, 0.5, 1]) },
  repeat_neighbors: {
    box: 4,
    limit: 1,
    build: (g) => {
      const r = wrap(g, C(ImpRepeat), moved(g, shape(g, C(ImpSphere), { radius: 0.3 }), [0.6, 0, 0.5]));
      r.props.spacing.setValue([2, 0, 2] as never);
      return r;
    },
  },
  repeat_centered: {
    box: 4,
    limit: 1,
    build: (g) => {
      const r = wrap(g, C(ImpRepeat), shape(g, C(ImpBox), { size: [0.4, 0.4, 0.4] }));
      r.props.spacing.setValue([1.5, 1.5, 0] as never);
      r.props.count.setValue([2, 0, 0] as never);
      r.props.neighbors.setValue(false as never);
      return r;
    },
  },
  mirror: { box: 2, limit: 1, build: (g) => wrap(g, C(ImpMirror), moved(g, shape(g, C(ImpBox), { size: [0.3, 0.5, 0.2] }), [0.6, 0.1, 0], [0, 20, 30])) },
  twist: { box: 2, limit: 1, build: (g) => wrap(g, C(ImpTwist), shape(g, C(ImpBox), { size: [0.8, 1.5, 0.3] })) },
  twist_strong: {
    box: 2,
    limit: 1,
    build: (g) => {
      const t = wrap(g, C(ImpTwist), shape(g, C(ImpBox), { size: [0.8, 1.5, 0.3] }));
      t.inputs.angle.defaultProp.setValue(180 as never);
      return t;
    },
  },
  // far from the axis a warp stretches space the most; this is where rays have to escape to the sky
  twist_far: { box: 60, limit: 1, build: (g) => wrap(g, C(ImpTwist), shape(g, C(ImpBox), { size: [0.8, 1.5, 0.3] })) },
  bend: { box: 3, limit: 1, build: (g) => wrap(g, C(ImpBend), shape(g, C(ImpBox), { size: [2, 0.3, 0.3] })) },
  bend_far: { box: 60, limit: 1, build: (g) => wrap(g, C(ImpBend), shape(g, C(ImpBox), { size: [2, 0.3, 0.3] })) },
  bend_strong: {
    box: 3,
    limit: 1,
    build: (g) => {
      const b = wrap(g, C(ImpBend), shape(g, C(ImpBox), { size: [2, 0.3, 0.3] }));
      b.inputs.angle.defaultProp.setValue(90 as never);
      return b;
    },
  },
  displace: {
    box: 2,
    limit: 1,
    build: (g) => {
      const d = wrap(g, C(ImpDisplace), shape(g, C(ImpSphere)));
      const e = add(g, new ImpExpr());
      e.applySpec([], "float");
      // 0.1 sin(4x) changes by at most 0.4 per unit
      e.props.script.setValue("0.1 * sin(p.x * 4.0)");
      d.props.steepness.setValue(0.4 as never);
      link(g, e, "result", d, "amount");
      return d;
    },
  },  ...exprDisplaceCases({
    // the product rule gives 0.2 · (3 + 3); the true bound is 0.2 · 3√2
    expr_sines: "0.2 * sin(p.x * 3.0) * sin(p.y * 3.0)",
    expr_mixed: "0.3 * smoothstep(-1.0, 1.0, p.y) + 0.1 * exp(0.5 * cos(p.z * 2.0)) * clamp(dot(p, vec3(0.3, 0.4, 0.0)), -1.0, 1.0)",
    expr_swizzle: "let q = p.zx * 2.0; 0.1 * length(vec3(sin(q), atan(p.y)))",
  }),
  rock_detail: { box: 2, limit: 1, build: (g) => wrap(g, C(ImpRockDetail), shape(g, C(ImpPlane))) },
  rock_detail_fine: {
    box: 2,
    limit: 1,
    build: (g) => {
      const r = wrap(g, C(ImpRockDetail), shape(g, C(ImpSphere)));
      for (const [k, v] of Object.entries({ scale: 1, octaves: 8, size: 1, band: 0.5, smoothness: 0.05 })) {
        r.props[k].setValue(v as never);
      }
      return r;
    },
  },
  ...noiseDisplaceCases(),
};

/**
 * Displace of a plane by each noise, with Steepness set to the bound plan 0009 derives, so the
 * check confirms the bound: the result must stay 1-Lipschitz.
 */
function noiseDisplaceCases() {
  const octaves = (l0: number, scale: number, k: number) => k * scale * l0 * (1 + 0.5 * 2) / 1.5;
  const W = WAVELET_SCALE * WAVELET_GRADIENT_BOUND;
  const cases: Record<string, { kind?: NoiseKind; style?: NoiseStyle; cells?: CellsKind; warp?: boolean; bound: number }> = {
    noise_gradient: { kind: NoiseKind.GRADIENT, style: NoiseStyle.FBM, bound: octaves(BASIS_SLOPE.gradient, 2, 0.5) },
    noise_value_ridged: { kind: NoiseKind.VALUE, style: NoiseStyle.RIDGED, bound: octaves(BASIS_SLOPE.value, 2, 1) },
    noise_simplex_turb: { kind: NoiseKind.SIMPLEX, style: NoiseStyle.TURBULENCE, bound: octaves(BASIS_SLOPE.simplex, 2, 1) },
    noise_wavelet: { kind: NoiseKind.WAVELET, style: NoiseStyle.FBM, bound: octaves(W, 2, 0.5) },
    cells_f1: { cells: CellsKind.F1, bound: 2 },
    cells_edges: { cells: CellsKind.F2_MINUS_F1, bound: 4 },
    // a warp of strength 0.25 and scale 2 stretches by at most 1 + 0.25 · √3 · 2 · 7.42 · 4/3
    noise_warped: {
      kind: NoiseKind.GRADIENT,
      style: NoiseStyle.FBM,
      warp: true,
      bound: octaves(BASIS_SLOPE.gradient, 2, 0.5) * (1 + 0.25 * Math.sqrt(3) * octaves(BASIS_SLOPE.gradient, 2, 1)),
    },
  };
  const out: typeof LIP_CASES = {};
  for (const [name, c] of Object.entries(cases)) {
    TRACKED[`displace_${name}`] = c.bound;
    out[`displace_${name}`] = {
      box: 2,
      limit: 1,
      build: (g) => {
        const d = wrap(g, C(ImpDisplace), shape(g, C(ImpPlane)));
        let n: Node;
        if (c.cells !== undefined) {
          n = shape(g, C(TexCells), { scale: 2 });
          n.props.kind.setValue(c.cells as never);
          link(g, n, "distance", d, "amount");
        } else {
          n = shape(g, C(TexNoise), { scale: 2 });
          n.props.kind.setValue(c.kind as never);
          n.props.style.setValue(c.style as never);
          link(g, n, "value", d, "amount");
          if (c.warp) {
            link(g, shape(g, C(TexWarp)), "vector", n, "vector");
          }
        }
        // ignored when the bound is tracked; 0 would make holes if it weren't
        d.props.steepness.setValue(0 as never);
        return d;
      },
    };
  }
  return out;
}


describe("implicit nodes", () => {
  it("tracks each noise's slope bound for Displace", () => {
    expect(Object.keys(TRACKED).length).toBe(7);
    for (const [name, expected] of Object.entries(TRACKED)) {
      const doc = scene((g) => LIP_CASES[name].build(g));
      const slot = compiled(doc).slots.find((sl) => sl.node instanceof ImpDisplace && sl.pack !== undefined);
      const [L, M] = slot!.pack!();
      expect(L / expected, name).toBeCloseTo(1, 4);
      expect(M, name).toBeCloseTo(1, 4);
    }
  });

  it("compiles every primitive", () => {
    const doc = scene((g) => {
      const prims = [C(ImpSphere), C(ImpBox), C(ImpTorus), C(ImpCylinder), C(ImpCapsule), C(ImpPlane)].map((c) => shape(g, c));
      return prims.reduce((a, b) => combine(g, C(ImpUnion), a, b));
    });
    golden("primitives", compiled(doc).wgsl);
  });

  it("compiles every combine operator", () => {
    const doc = scene((g) => {
      const ops = [C(ImpUnion), C(ImpIntersect), C(ImpSubtract), C(ImpSmoothUnion), C(ImpSmoothIntersect), C(ImpSmoothSubtract)];
      return ops.map((op) => combine(g, op, shape(g, C(ImpSphere)), shape(g, C(ImpBox)))).reduce((a, b) => combine(g, C(ImpUnion), a, b));
    });
    const s = compiled(doc);
    golden("combine", s.wgsl);
    for (const helper of ["sdf_max(", "sdf_sub(", "sdf_smin(", "sdf_smax(", "sdf_ssub("]) {
      expect(s.wgsl.split("fn sdf_root")[1]).toContain(helper);
    }
  });

  it("compiles the domain operators and displace", () => {
    const domain = scene((g) =>
      [LIP_CASES.repeat_neighbors, LIP_CASES.twist, LIP_CASES.bend].map((c) => c.build(g)).reduce((a, b) => combine(g, C(ImpUnion), a, b))
    );
    golden("domain", compiled(domain).wgsl);
    golden("displace", compiled(scene((g) => LIP_CASES.displace.build(g))).wgsl);
  });

  it("packs Repeat without infinities", () => {
    expect(packRepeat([2, 0, -1], [3, 0, 0.4])).toEqual([2, 0, 0, 0, 0.5, 0, 0, 0, 3, 1e9, 1e9, 0]);
  });

  it("checks one neighbor cell per repeated axis, and recompiles only when that changes", () => {
    let repeat: Node | undefined;
    const doc = scene((g) => (repeat = LIP_CASES.repeat_neighbors.build(g)));
    const calls = (s: string) => (s.split("fn sdf_root")[1].match(/= s_\d+\(/g) ?? []).length;
    const two = compiled(doc);
    expect(calls(two.wgsl)).toBe(4); // X and Z repeat: 2^2 cells

    repeat!.props.spacing.setValue([3, 0, 1] as never);
    expect(compileDocument(doc).hash).toBe(two.hash);

    repeat!.props.spacing.setValue([3, 1, 1] as never);
    expect(calls(compileDocument(doc).wgsl)).toBe(8);

    repeat!.props.neighbors.setValue(false as never);
    expect(calls(compileDocument(doc).wgsl)).toBe(1);
  });

  it("writes one Lipschitz-check scene per node", () => {
    for (const [name, c] of Object.entries(LIP_CASES)) {
      const s = compiled(scene(c.build));
      const values = Array.from(params(s), (v) => Number(v.toPrecision(7)));
      golden(name, `// lip: ${JSON.stringify({ box: c.box, limit: c.limit, params: values })}\n${s.wgsl}`, "lip");
    }
  });
});
