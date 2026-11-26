import { EnumProperty, FloatProperty, nodegraph } from "../../pathux_core.js";
import { AppNode, type NodeFamily } from "../base.js";
import { both, bound, constantBound, exactArith, exactLow, productSlope, UNKNOWN, type Bound, type BoundContext } from "../codegen/bounds.js";
import type { DualContext, EmitContext, EmitOutputs } from "../codegen/context.js";
import { ScalarSocket, VectorSocket } from "../sockets.js";

/** Nodes that work the same in both graphs: plain numbers and vectors. */
class CommonNode extends AppNode {
  static override nodeFamily(): NodeFamily {
    return "both";
  }
}

export class MathValue extends CommonNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "MathValue",
      uiName: "Value",
      description: "A number you set, for feeding several inputs at once",
      outputs: { value: new ScalarSocket("out", { uiName: "Value", description: "The number" }) },
      props: { value: new FloatProperty(1).setUIName("Value").setDescription("The number this node outputs").noUnits() },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { value: ctx.param("value") };
  }
  override bounds(ctx: BoundContext): Record<string, Bound> {
    return { value: constantBound(() => ctx.read("value")) };
  }
}
nodegraph.registerNodeType(MathValue);

export enum MathOpKind {
  ADD,
  SUBTRACT,
  MULTIPLY,
  DIVIDE,
  POWER,
  MIN,
  MAX,
  MODULO,
}

/** WGSL for each operation, guarded so no input value gives NaN. */
const MATH_OPS: Record<MathOpKind, (a: string, b: string) => string> = {
  [MathOpKind.ADD]: (a, b) => `${a} + ${b}`,
  [MathOpKind.SUBTRACT]: (a, b) => `${a} - ${b}`,
  [MathOpKind.MULTIPLY]: (a, b) => `${a} * ${b}`,
  [MathOpKind.DIVIDE]: (a, b) => `${a} / select(${b}, 1e-30, ${b} == 0.0)`,
  [MathOpKind.POWER]: (a, b) => `pow(abs(${a}), ${b})`,
  [MathOpKind.MIN]: (a, b) => `min(${a}, ${b})`,
  [MathOpKind.MAX]: (a, b) => `max(${a}, ${b})`,
  [MathOpKind.MODULO]: (a, b) => `xm_mod1(${a}, ${b})`,
};

/** The dual helper differentiating each of MATH_OPS, guards included. */
const DUAL_MATH_OPS: Record<MathOpKind, string> = {
  [MathOpKind.ADD]: "add",
  [MathOpKind.SUBTRACT]: "sub",
  [MathOpKind.MULTIPLY]: "mul",
  [MathOpKind.DIVIDE]: "divsafe",
  [MathOpKind.POWER]: "pow",
  [MathOpKind.MIN]: "min",
  [MathOpKind.MAX]: "max",
  [MathOpKind.MODULO]: "mod",
};

/**
 * The least the WGSL divisor's size can be. MATH_OPS' guard turns an exact zero into 1e-30, but
 * a value within its error of zero may reach the GPU as something tinier: 0 then, for an
 * infinite bound.
 */
const divisor = (b: Bound) => {
  const low = exactLow(b)!;
  return () => (b.exact!() === 0 && !(b.err?.() ?? 0) ? 1e-30 : low());
};

/**
 * Each operation on known values as the GPU computes it, in f32. Only the ones WGSL rounds
 * correctly: its divide and pow are a few ULP off, which a later subtraction could blow up.
 */
const EXACT_OPS: Partial<Record<MathOpKind, "+" | "-" | "*" | "min" | "max">> = {
  [MathOpKind.ADD]: "+",
  [MathOpKind.SUBTRACT]: "-",
  [MathOpKind.MULTIPLY]: "*",
  [MathOpKind.MIN]: "min",
  [MathOpKind.MAX]: "max",
};

/** The magnitude bound of each operation, from the inputs' (plan 0009, Rules). */
function mathMagnitude(op: MathOpKind, a: Bound, b: Bound): (() => number) | undefined {
  const m = both(a.M, b.M);
  switch (op) {
    case MathOpKind.ADD:
    case MathOpKind.SUBTRACT:
      return m && (() => m[0]() + m[1]());
    case MathOpKind.MULTIPLY:
      return m && (() => m[0]() * m[1]());
    case MathOpKind.DIVIDE: {
      const am = a.M;
      if (b.varies || am === undefined || b.exact === undefined) {
        return undefined;
      }
      const den = divisor(b);
      return () => am() / den();
    }
    case MathOpKind.MIN:
    case MathOpKind.MAX:
      return m && (() => Math.max(m[0](), m[1]()));
    case MathOpKind.MODULO:
      // A - B*floor(A/B) lies between 0 and B in exact arithmetic, but f32 rounds the floor
      // once A/B passes 2^24; this holds either way
      return m && (() => 2 * m[0]() + m[1]());
  }
  return undefined;
}

/** The slope bound of each operation, for inputs at least one of which varies. */
function mathSlope(op: MathOpKind, a: Bound, b: Bound): (() => number) | undefined {
  const l = both(a.L, b.L);
  switch (op) {
    case MathOpKind.ADD:
    case MathOpKind.SUBTRACT:
      return l && (() => l[0]() + l[1]());
    case MathOpKind.MULTIPLY:
      return productSlope(a, b);
    case MathOpKind.DIVIDE: {
      const al = a.L;
      if (b.varies || al === undefined || b.exact === undefined) {
        return undefined;
      }
      const den = divisor(b);
      return () => al() / den();
    }
    case MathOpKind.MIN:
    case MathOpKind.MAX:
      return l && (() => Math.max(l[0](), l[1]()));
  }
  return undefined;
}

export function mathBound(op: MathOpKind, a: Bound, b: Bound): Bound {
  const M = mathMagnitude(op, a, b);
  if (!a.varies && !b.varies) {
    const kind = EXACT_OPS[op];
    const { exact, err } = kind !== undefined ? exactArith(kind, a, b) : {};
    return { varies: false, L: () => 0, M: exact ? () => Math.abs(exact()) + (err?.() ?? 0) : M, exact, err };
  }
  return bound(mathSlope(op, a, b), M);
}

export class MathOp extends CommonNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "MathOp",
      uiName: "Math",
      description: "Combines two numbers",
      inputs: {
        a: new ScalarSocket("in", { uiName: "A", description: "First number" }, 0),
        b: new ScalarSocket("in", { uiName: "B", description: "Second number" }, 0),
      },
      outputs: { value: new ScalarSocket("out", { uiName: "Value", description: "The result" }) },
      props: {
        op: new EnumProperty(MathOpKind.ADD, {
          Add: MathOpKind.ADD,
          Subtract: MathOpKind.SUBTRACT,
          Multiply: MathOpKind.MULTIPLY,
          Divide: MathOpKind.DIVIDE,
          Power: MathOpKind.POWER,
          Minimum: MathOpKind.MIN,
          Maximum: MathOpKind.MAX,
          Modulo: MathOpKind.MODULO,
        })
          .setUIName("Operation")
          .setDescription("How A and B combine. Divide by zero gives a very large number; Modulo is floored, so it is never negative for a positive B"),
      },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const op = MATH_OPS[ctx.constant("op") as MathOpKind] ?? MATH_OPS[MathOpKind.ADD];
    return { value: ctx.temp(op(ctx.input("a"), ctx.input("b"))) };
  }
  override bounds(ctx: BoundContext): Record<string, Bound> {
    const op = ctx.read("op") as MathOpKind;
    return { value: op in MATH_OPS ? mathBound(op, ctx.input("a"), ctx.input("b")) : UNKNOWN };
  }
  override emitDual(ctx: DualContext): EmitOutputs {
    const op = DUAL_MATH_OPS[ctx.constant("op") as MathOpKind] ?? "add";
    return { value: ctx.temp(ctx.dual.call(op, 1, ctx.input("a"), ctx.input("b"))) };
  }
}
nodegraph.registerNodeType(MathOp);

export class VecCompose extends CommonNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "VecCompose",
      uiName: "Combine XYZ",
      description: "Builds a vector from three numbers",
      inputs: {
        x: new ScalarSocket("in", { uiName: "X", description: "The X component" }),
        y: new ScalarSocket("in", { uiName: "Y", description: "The Y component" }),
        z: new ScalarSocket("in", { uiName: "Z", description: "The Z component" }),
      },
      outputs: { vector: new VectorSocket("out", { uiName: "Vector", description: "The vector" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { vector: ctx.temp(`vec3f(${ctx.input("x")}, ${ctx.input("y")}, ${ctx.input("z")})`) };
  }
  override bounds(ctx: BoundContext): Record<string, Bound> {
    const parts = ["x", "y", "z"].map((k) => ctx.input(k));
    const norm = (get: (b: Bound) => (() => number) | undefined) => {
      const fs = parts.map(get);
      return fs.every((f) => f !== undefined) ? () => Math.hypot(...fs.map((f) => f!())) : undefined;
    };
    return { vector: { varies: parts.some((b) => b.varies), L: norm((b) => b.L), M: norm((b) => b.M) } };
  }
  override emitDual(ctx: DualContext): EmitOutputs {
    const parts = ["x", "y", "z"].map((k) => ctx.temp(ctx.input(k)));
    return { vector: ctx.temp(ctx.dual.construct(3, parts)) };
  }
}
nodegraph.registerNodeType(VecCompose);

export class VecSplit extends CommonNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "VecSplit",
      uiName: "Separate XYZ",
      description: "Splits a vector into its three components",
      inputs: { vector: new VectorSocket("in", { uiName: "Vector", description: "The vector to split" }) },
      outputs: {
        x: new ScalarSocket("out", { uiName: "X", description: "The X component" }),
        y: new ScalarSocket("out", { uiName: "Y", description: "The Y component" }),
        z: new ScalarSocket("out", { uiName: "Z", description: "The Z component" }),
      },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const v = ctx.temp(ctx.input("vector"));
    return { x: `${v}.x`, y: `${v}.y`, z: `${v}.z` };
  }
  override bounds(ctx: BoundContext): Record<string, Bound> {
    const { varies, L, M } = ctx.input("vector");
    const b: Bound = { varies, L, M };
    return { x: b, y: b, z: b };
  }
  override emitDual(ctx: DualContext): EmitOutputs {
    const v = ctx.temp(ctx.input("vector"));
    return { x: ctx.temp(ctx.dual.swizzle(v, "x")), y: ctx.temp(ctx.dual.swizzle(v, "y")), z: ctx.temp(ctx.dual.swizzle(v, "z")) };
  }
}
nodegraph.registerNodeType(VecSplit);
