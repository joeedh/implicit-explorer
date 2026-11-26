import { EnumProperty, FloatProperty, nodegraph } from "../../pathux_core.js";
import { AppNode, type NodeFamily } from "../base.js";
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
  override emitDual(ctx: DualContext): EmitOutputs {
    const v = ctx.temp(ctx.input("vector"));
    return { x: ctx.temp(ctx.dual.swizzle(v, "x")), y: ctx.temp(ctx.dual.swizzle(v, "y")), z: ctx.temp(ctx.dual.swizzle(v, "z")) };
  }
}
nodegraph.registerNodeType(VecSplit);
