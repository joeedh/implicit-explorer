import { describe, expect, it } from "vitest";
import { nodegraph } from "../src/pathux_core.js";
import { GraphFamily } from "../src/core/document/families.js";
import { AppNode, nodeFamilyOf } from "../src/graph/base.js";
import { compileDocument } from "../src/graph/codegen/index.js";
import type { DualContext, EmitContext, EmitOutputs } from "../src/graph/codegen/context.js";
import { DUAL_COST, dualSize } from "../src/graph/codegen/dual.js";
import { ShaderNode } from "../src/graph/nodes/shader/base.js";
import { ScalarSocket, VectorSocket } from "../src/graph/sockets.js";
import {
  CellsKind,
  MathOp,
  MathOpKind,
  MathValue,
  NoiseKind,
  NoiseStyle,
  ShdBump,
  ShdExpr,
  ShdGeometry,
  ShdOutput,
  ShdPrincipled,
  TexCells,
  TexEroded,
  TexGabor,
  TexNoise,
  TexSparse,
  TexWarp,
  VecSplit,
} from "../src/graph/nodes/index.js";
import { add, emptyDoc, errors, golden, link } from "./helpers.js";

type Node = nodegraph.Node;
type Graph = nodegraph.Graph;

/** The gradient of its input, as a color; stands in for plan 0008's Gradient node. */
class TstGradient extends ShaderNode {
  static override listed = false;
  static override gradientInputs = ["value"];
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "TstGradient",
      uiName: "Test Gradient",
      description: "Test only",
      inputs: { value: new ScalarSocket("in", { uiName: "Value", description: "The value" }, 0) },
      outputs: { gradient: new VectorSocket("out", { uiName: "Gradient", description: "Its gradient" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { gradient: ctx.temp(ctx.gradient("value")) };
  }
}
nodegraph.registerNodeType(TstGradient);

/** Reads the local point while its vector is unlinked, like Noise; plan 0008's group case. */
class TstLocal extends ShaderNode {
  static override listed = false;
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "TstLocal",
      uiName: "Test Local",
      description: "Test only",
      inputs: { vector: new VectorSocket("in", { uiName: "Vector", description: "Where", noDefault: true }) },
      outputs: { value: new ScalarSocket("out", { uiName: "Value", description: "Its length" }) },
    };
  }
  private point(ctx: EmitContext): string | undefined {
    return ctx.linked("vector") ? undefined : `${ctx.si}.Plocal`;
  }
  override readsPoint(ctx: EmitContext): boolean {
    return this.point(ctx) !== undefined;
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { value: ctx.temp(`length(${this.point(ctx) ?? ctx.input("vector")})`) };
  }
  override emitDual(ctx: DualContext): EmitOutputs {
    const p = this.point(ctx);
    const v = p !== undefined ? ctx.dual.position(p) : ctx.input("vector");
    return { value: ctx.temp(ctx.dual.call("length", 3, v)) };
  }
}
nodegraph.registerNodeType(TstLocal);

function shaderDoc() {
  const doc = emptyDoc();
  const g = doc.materials[0].graph;
  for (const n of [...g.nodes]) {
    if (!(n instanceof ShdOutput)) {
      g.remove(n);
    }
  }
  const out = g.nodes.find((n) => n instanceof ShdOutput)!;
  const surf = add(g, new ShdPrincipled());
  link(g, surf, "surface", out, "surface");
  return { doc, g, surf };
}

/** The material's function body. */
function material(wgsl: string): string {
  const start = wgsl.indexOf("fn material_");
  return wgsl.slice(start, wgsl.indexOf("\n}\n", start));
}

const DUAL_WGSL = /\bD[1-4]\b|\bd[1-4]_/;

function shaderExpr(g: Graph, script: string, output = "float"): ShdExpr {
  const e = add(g, new ShdExpr());
  e.applySpec([], output as "float");
  e.props.script.setValue(script);
  return e;
}

describe("dual mode", () => {
  it("adds nothing to a scene without gradients", () => {
    const { doc, g, surf } = shaderDoc();
    const geo = add(g, new ShdGeometry());
    const split = add(g, new VecSplit());
    link(g, geo, "position", split, "vector");
    link(g, split, "x", surf, "roughness");
    expect(compileDocument(doc).wgsl).not.toMatch(DUAL_WGSL);
  });

  it("gives a zero gradient, with no dual code, for an unlinked or constant input", () => {
    const { doc, g, surf } = shaderDoc();
    const grad = add(g, new TstGradient());
    link(g, grad, "gradient", surf, "baseColor");
    let scene = compileDocument(doc);
    expect(errors(scene)).toEqual([]);
    expect(scene.wgsl).not.toMatch(DUAL_WGSL);

    const value = add(g, new MathValue());
    const op = add(g, new MathOp());
    op.props.op.setValue(MathOpKind.MULTIPLY);
    link(g, value, "value", op, "a");
    link(g, op, "value", grad, "value");
    scene = compileDocument(doc);
    expect(scene.wgsl).not.toMatch(DUAL_WGSL);
    expect(material(scene.wgsl)).toContain("vec3f(0.0)");
  });

  it("differentiates math on the position, and emits a shared node once", () => {
    const { doc, g, surf } = shaderDoc();
    const geo = add(g, new ShdGeometry());
    const split = add(g, new VecSplit());
    const sq = add(g, new MathOp());
    sq.props.op.setValue(MathOpKind.MULTIPLY);
    const grad = add(g, new TstGradient());
    link(g, geo, "position", split, "vector");
    link(g, split, "x", sq, "a");
    link(g, split, "y", sq, "b");
    link(g, sq, "value", grad, "value");
    link(g, grad, "gradient", surf, "baseColor");
    link(g, sq, "value", surf, "roughness"); // the same node, also as a plain value

    const scene = compileDocument(doc);
    expect(errors(scene)).toEqual([]);
    const body = material(scene.wgsl);
    expect(body.match(/d1_mul\(/g)).toHaveLength(1);
    expect(body).not.toMatch(/\.x \* /);
    expect(body).toMatch(/d_finite3\(t\d+\.d\)/);
    golden("dual_math", scene.wgsl);
  });

  it("differentiates every expression built-in", () => {
    const { doc, g, surf } = shaderDoc();
    const e = shaderExpr(
      g,
      [
        "let a = P.x;",
        "let b = P.yz;",
        "let c = vec4(P, 1.0);",
        "let s = sin(a) + cos(a) + tan(a) + atan(a) + abs(a) + sign(a) + floor(a) + ceil(a) + fract(a) + exp(a);",
        "let s2 = radians(a) + degrees(a) + asin(a) + acos(a) + sqrt(a) + log(a);",
        "let t = atan2(a, b.x) + min(a, 1.0) + max(a, 2.0) + step(0.5, a) + pow(a, 2.0) + mod(a, 3.0);",
        "let t2 = clamp(a, 0.0, 1.0) + mix(a, 2.0, 0.3) + smoothstep(0.0, 1.0, a);",
        "let u = length(P) + distance(P, N) + dot(b, b) + length(cross(P, V)) + normalize(c).w + a % 2.0 - a / 3.0 * -a;",
        "let w = select(b, vec2(1.0), b > vec2(0.0)).x + select(a, 2.0, a > 1.0 && u < 3.0);",
        "s + s2 + t + t2 + u + w + length(c.xy) + vec3(a).y + vec3(b, a).z + length(Plocal)",
      ].join("\n")
    );
    const grad = add(g, new TstGradient());
    link(g, e, "result", grad, "value");
    link(g, grad, "gradient", surf, "baseColor");
    const scene = compileDocument(doc);
    expect(errors(scene)).toEqual([]);
    expect(material(scene.wgsl)).toContain("d4_normalize(");
    golden("dual_expr", scene.wgsl);
  });

  it("sees a point read through an exposed, unconnected group input", () => {
    const { doc, g, surf } = shaderDoc();
    const geo = add(g, new ShdGeometry());
    const local = add(g, new TstLocal());
    const grad = add(g, new TstGradient());
    link(g, geo, "position", local, "vector");
    link(g, local, "value", grad, "value");
    link(g, grad, "gradient", surf, "baseColor");

    const made = nodegraph.createGroup(g, [local.id], "shader_group_1");
    doc.groups.save("shader_group_1", GraphFamily.SHADER, made.def);
    const [key] = Object.keys(made.node.inputs).filter((k) => made.node.inputs[k].edges.length > 0);
    g.disconnect(made.node.inputs[key].edges[0], made.node.inputs[key]);

    const body = material(compileDocument(doc).wgsl);
    expect(body).toContain("d3_length(");
    expect(body).toContain("si.Plocal");
  });

  it("counts dual emissions toward the material size", () => {
    const build = (gradient: boolean) => {
      const { doc, g, surf } = shaderDoc();
      const geo = add(g, new ShdGeometry());
      const split = add(g, new VecSplit());
      link(g, geo, "position", split, "vector");
      if (gradient) {
        const grad = add(g, new TstGradient());
        link(g, split, "x", grad, "value");
        link(g, grad, "gradient", surf, "baseColor");
      } else {
        link(g, split, "x", surf, "roughness");
      }
      return compileDocument(doc).materialSize;
    };
    // Geometry, Separate XYZ, Principled and Output, plain
    expect(build(false)).toBe(4);
    // Geometry and Separate XYZ in dual mode only, then the gradient node, Principled and Output
    expect(build(true)).toBe(2 * DUAL_COST + 3);
  });

  it("has a dual emitter on every node that can carry a gradient", () => {
    const missing: string[] = [];
    for (const cls of nodegraph.NodeClasses.values()) {
      const c = cls as unknown as typeof AppNode;
      const family = nodeFamilyOf(cls);
      if (family === undefined || family === GraphFamily.IMPLICIT) {
        continue;
      }
      const node = new (cls as unknown as new () => Node)();
      const numeric = (socks: Record<string, nodegraph.NodeSocketBase>) =>
        Object.values(socks).some((s) => dualSize(s.type) !== undefined);
      const canVary = numeric(node.inputs) || c.prototype.readsPoint !== AppNode.prototype.readsPoint;
      // a node that takes gradients has none of its own (no second derivatives)
      if (c.gradientInputs.length > 0) {
        continue;
      }
      if (numeric(node.outputs) && canVary && c.prototype.emitDual === AppNode.prototype.emitDual) {
        missing.push(c.graphDef().typeName);
      }
    }
    expect(missing.sort()).toEqual([]);
  });
});

/** A Bump of height into Principled's normal. */
function bumped(height: (g: Graph) => [Node, string]) {
  const { doc, g, surf } = shaderDoc();
  const bump = add(g, new ShdBump());
  const [src, key] = height(g);
  link(g, src, key, bump, "height");
  link(g, bump, "normal", surf, "normal");
  return { doc, g, surf, bump };
}

describe("noise gradients and Bump", () => {
  const noise = (cls: new () => Node, props: Record<string, number> = {}) => (g: Graph): [Node, string] => {
    const n = add(g, new cls());
    for (const [k, v] of Object.entries(props)) {
      n.props[k].setValue(v);
    }
    return [n, Object.keys(n.outputs)[0]];
  };

  it("differentiates every noise node through its twin", () => {
    const cases: [string, new () => Node, Record<string, number>][] = [
      ["noise_gradient_fbm_grad(", TexNoise, {}],
      ["noise_simplex_ridged_grad(", TexNoise, { kind: NoiseKind.SIMPLEX, style: NoiseStyle.RIDGED }],
      ["noise_wavelet_turb_grad(", TexNoise, { kind: NoiseKind.WAVELET, style: NoiseStyle.TURBULENCE }],
      ["noise_cells(", TexCells, { kind: CellsKind.F2_MINUS_F1 }],
      ["noise_gabor_grad(", TexGabor, {}],
      ["noise_sparse_grad(", TexSparse, {}],
      ["noise_eroded_gradient_grad(", TexEroded, {}],
    ];
    for (const [fn, cls, props] of cases) {
      const { doc } = bumped(noise(cls, props));
      const scene = compileDocument(doc);
      expect(errors(scene), fn).toEqual([]);
      const body = material(scene.wgsl);
      expect(body, fn).toContain(fn);
      expect(body, fn).toContain("si.J");
      expect(scene.wgsl, fn).toContain("const LOCAL_JACOBIAN = true;");
    }
  });

  it("differentiates Warp, Strength included, into a noise's vector", () => {
    const { doc, g } = bumped((g) => {
      const warp = add(g, new TexWarp());
      const n = add(g, new TexNoise());
      link(g, warp, "vector", n, "vector");
      return [n, "value"];
    });
    const geo = add(g, new ShdGeometry());
    const split = add(g, new VecSplit());
    link(g, geo, "position", split, "vector");
    link(g, split, "y", g.nodes.find((n) => n instanceof TexWarp)!, "strength");
    const scene = compileDocument(doc);
    expect(errors(scene)).toEqual([]);
    const body = material(scene.wgsl);
    expect(body.match(/noise_gradient_fbm_grad\(/g)).toHaveLength(4);
    expect(body).toContain("d3_add(");
    golden("dual_noise", scene.wgsl);
  });

  it("warns when an input it treats as constant varies", () => {
    const { doc, g } = bumped(noise(TexNoise));
    const geo = add(g, new ShdGeometry());
    const split = add(g, new VecSplit());
    link(g, geo, "position", split, "vector");
    link(g, split, "x", g.nodes.find((n) => n instanceof TexNoise)!, "roughness");
    const warnings = compileDocument(doc).messages.filter((m) => m.warning).map((m) => m.message);
    expect(warnings.some((w) => w.includes("ignores how Roughness changes"))).toBe(true);
  });

  it("estimates the Jacobian only when a gradient reads the local point", () => {
    const { doc } = bumped((g) => {
      const geo = add(g, new ShdGeometry());
      const n = add(g, new TexNoise());
      link(g, geo, "position", n, "vector");
      return [n, "value"];
    });
    let scene = compileDocument(doc);
    expect(scene.wgsl).toContain("const LOCAL_JACOBIAN = false;");
    expect(material(scene.wgsl)).not.toContain("si.J");

    // a plain local-point noise, with no gradient asked of it
    const plain = shaderDoc();
    link(plain.g, add(plain.g, new TexNoise()), "value", plain.surf, "roughness");
    scene = compileDocument(plain.doc);
    expect(scene.wgsl).toContain("const LOCAL_JACOBIAN = false;");
    expect(scene.wgsl).not.toMatch(DUAL_WGSL);
  });

  it("bumps with the noise, and passes the plain normal without a height", () => {
    const { doc } = bumped(noise(TexNoise));
    const scene = compileDocument(doc);
    golden("dual_bump", scene.wgsl);
    expect(material(scene.wgsl)).toMatch(/Surface\([^\n]*, t\d+, clamp\(params\[\d+\]\.x, 0\.0, 1\.0\), clamp\(params\[\d+\]\.xyz, vec3f\(0\.002\), vec3f\(1000\.0\)\)\)/);

    const flat = shaderDoc();
    const bump = add(flat.g, new ShdBump());
    link(flat.g, bump, "normal", flat.surf, "normal");
    const wgsl = compileDocument(flat.doc).wgsl;
    expect(wgsl).not.toMatch(DUAL_WGSL);
    expect(material(wgsl)).toContain("vec3f(0.0)");
  });
});
