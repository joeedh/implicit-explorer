import { nodegraph } from "../../../pathux_core.js";
import type { EmitContext, EmitOutputs } from "../../codegen/context.js";
import { ColorSocket, ScalarSocket, SurfaceSocket, VectorSocket } from "../../sockets.js";
import { ShaderNode } from "./base.js";

/** The shortest mean free path of the random walk, below which it is as good as plain diffuse. */
const MIN_SSS_RADIUS = "0.002";

export class ShdPrincipled extends ShaderNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ShdPrincipled",
      uiName: "Principled Surface",
      description: "A physically based surface: plastics, stone, metals and anything between",
      inputs: {
        baseColor: new ColorSocket("in", { uiName: "Base color", description: "The surface's color. For a metal, the color of its reflections" }, [0.8, 0.8, 0.8]),
        roughness: new ScalarSocket("in", { uiName: "Roughness", description: "0 is a mirror, 1 is fully matte" }, 0.5),
        metallic: new ScalarSocket("in", { uiName: "Metallic", description: "0 is a non-metal such as plastic, 1 is a metal" }, 0),
        specular: new ScalarSocket(
          "in",
          { uiName: "Specular", description: "How much a non-metal reflects when seen head-on, from 0 to 1. 0.5 is 4%, which suits most materials" },
          0.5
        ),
        subsurface: new ScalarSocket(
          "in",
          {
            uiName: "Subsurface",
            description:
              "How much of the diffuse reflection scatters under the surface before it leaves, as in wax, skin or marble, from 0 to 1. Soft light bleeds past shadow edges. The path tracer simulates it through the shape's inside; the preview only softens the shading. The base color is the color the scattered light has after many scatterings",
          },
          0
        ),
        subsurfaceRadius: new VectorSocket(
          "in",
          {
            uiName: "Subsurface radius",
            description:
              "How far light travels under the surface between scatterings, on average, in scene units. Larger is softer and more translucent. A different value for each of red, green and blue makes the scattered light shift color with depth, as in skin, where red travels furthest. Has an effect only where Subsurface is above 0, and only in the path tracer",
          },
          [0.2, 0.2, 0.2]
        ),
        emission: new ColorSocket("in", { uiName: "Emission", description: "The color of the light the surface gives off" }, [0, 0, 0]),
        emissionStrength: new ScalarSocket("in", { uiName: "Emission strength", description: "Multiplies the emission color. Can be above 1" }, 1),
        normal: new VectorSocket("in", {
          uiName: "Normal",
          description: "The direction to shade with, such as a Bump node's. Unlinked, it's the surface's own normal",
          noDefault: true,
        }),
      },
      outputs: { surface: new SurfaceSocket("out", { uiName: "Surface", description: "The surface" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const bc = `clamp(${ctx.input("baseColor")}, vec3f(0.0), vec3f(1.0))`;
    const r = `clamp(${ctx.input("roughness")}, 0.0, 1.0)`;
    const m = `clamp(${ctx.input("metallic")}, 0.0, 1.0)`;
    const s = `clamp(${ctx.input("specular")}, 0.0, 1.0)`;
    const e = `max(${ctx.input("emission")}, vec3f(0.0)) * max(${ctx.input("emissionStrength")}, 0.0)`;
    const n = ctx.linked("normal") ? ctx.input("normal") : `${ctx.si}.N`;
    // the weight is a live parameter, so the compiled code only changes when it crosses 0
    if (ctx.linked("subsurface") || Number(ctx.read("in:subsurface")) > 0) {
      ctx.usesSubsurface();
    }
    const ss = `clamp(${ctx.input("subsurface")}, 0.0, 1.0)`;
    const sr = `clamp(${ctx.input("subsurfaceRadius")}, vec3f(${MIN_SSS_RADIUS}), vec3f(1000.0))`;
    return { surface: ctx.temp(`Surface(${bc}, ${r}, ${m}, ${e}, ${s}, ${n}, ${ss}, ${sr})`) };
  }
}
nodegraph.registerNodeType(ShdPrincipled);

export class ShdEmission extends ShaderNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ShdEmission",
      uiName: "Emission",
      description: "A surface that only gives off light and reflects none",
      inputs: {
        color: new ColorSocket("in", { uiName: "Color", description: "The color of the light" }, [1, 1, 1]),
        strength: new ScalarSocket("in", { uiName: "Strength", description: "Multiplies the color. Can be above 1" }, 1),
      },
      outputs: { surface: new SurfaceSocket("out", { uiName: "Surface", description: "The emitting surface" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const e = `max(${ctx.input("color")}, vec3f(0.0)) * max(${ctx.input("strength")}, 0.0)`;
    return { surface: ctx.temp(`Surface(vec3f(0.0), 1.0, 0.0, ${e}, 0.0, ${ctx.si}.N, 0.0, vec3f(0.2))`) };
  }
}
nodegraph.registerNodeType(ShdEmission);

export class ShdMixSurface extends ShaderNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ShdMixSurface",
      uiName: "Mix Surface",
      description: "Blends two surfaces by blending each of their settings",
      inputs: {
        a: new SurfaceSocket("in", { uiName: "A", description: "The surface at factor 0" }),
        b: new SurfaceSocket("in", { uiName: "B", description: "The surface at factor 1" }),
        factor: new ScalarSocket("in", { uiName: "Factor", description: "0 gives A, 1 gives B, and values between blend them" }, 0.5),
      },
      outputs: { surface: new SurfaceSocket("out", { uiName: "Surface", description: "The blended surface" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const t = `clamp(${ctx.input("factor")}, 0.0, 1.0)`;
    return { surface: ctx.temp(`surface_mix(${ctx.input("a")}, ${ctx.input("b")}, ${t})`) };
  }
}
nodegraph.registerNodeType(ShdMixSurface);
