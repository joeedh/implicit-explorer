import { BoolProperty, nodegraph } from "../../../pathux_core.js";
import type { EmitContext, EmitOutputs } from "../../codegen/context.js";
import { ScalarSocket, VectorSocket } from "../../sockets.js";
import { ShaderNode } from "./base.js";

/**
 * Tilts the normal by the slope of a height, as if the surface were displaced by it, without
 * moving the surface. The slope is the height's exact gradient (plan 0008).
 */
export class ShdBump extends ShaderNode {
  static override gradientInputs = ["height"];

  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ShdBump",
      uiName: "Bump",
      description:
        "Makes a surface look bumpy by tilting its normal along the slopes of a height, such as a noise. The shape itself doesn't change",
      inputs: {
        height: new ScalarSocket("in", { uiName: "Height", description: "How far each point would stand out, in units of Distance" }, 0),
        distance: new ScalarSocket(
          "in",
          { uiName: "Distance", description: "How far one unit of Height would move the surface, in world units. Larger is bumpier" },
          0.05
        ),
        strength: new ScalarSocket("in", { uiName: "Strength", description: "Blends from the plain normal at 0 to the full bump at 1" }, 1),
        normal: new VectorSocket("in", {
          uiName: "Normal",
          description: "The normal to tilt, such as another Bump's, to stack bumps. Unlinked, it's the surface's own normal",
          noDefault: true,
        }),
      },
      outputs: { normal: new VectorSocket("out", { uiName: "Normal", description: "The tilted normal, for a surface's Normal input" }) },
      props: {
        invert: new BoolProperty(false)
          .setUIName("Invert")
          .setDescription("Treats the height as a depth, so high values become dents instead of bumps"),
      },
    };
  }

  /**
   * With g the height's gradient times Distance, the surface displaced by it along N has the
   * normal N - (g - (g·N) N) to first order. The tangent part only tilts N, so the result
   * stays in N's hemisphere, and mixing by Strength keeps it there.
   */
  override emit(ctx: EmitContext): EmitOutputs {
    const n = ctx.temp(ctx.linked("normal") ? `xm_normalize3(${ctx.input("normal")})` : `${ctx.si}.N`);
    const sign = ctx.constant("invert") ? "-" : "";
    const g = ctx.temp(`${sign}${ctx.input("distance")} * ${ctx.gradient("height")}`);
    const bumped = `xm_normalize3(${n} - (${g} - dot(${g}, ${n}) * ${n}))`;
    const t = `clamp(${ctx.input("strength")}, 0.0, 1.0)`;
    return { normal: ctx.temp(`xm_normalize3(mix(${n}, ${bumped}, ${t}))`) };
  }
}
nodegraph.registerNodeType(ShdBump);

/** The slope of a value: which way and how fast it grows, in world space. */
export class ShdGradient extends ShaderNode {
  static override gradientInputs = ["value"];

  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ShdGradient",
      uiName: "Gradient",
      description: "Which way a value grows fastest at each point, and how fast: its slope, in world space",
      inputs: { value: new ScalarSocket("in", { uiName: "Value", description: "The value to take the slope of, such as a noise" }, 0) },
      outputs: {
        gradient: new VectorSocket("out", {
          uiName: "Gradient",
          description: "Points the way the value grows. Its length is how much the value changes per world unit",
        }),
      },
    };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    return { gradient: ctx.temp(ctx.gradient("value")) };
  }
}
nodegraph.registerNodeType(ShdGradient);
