import { nodegraph } from "../../pathux_core.js";
import { GraphFamily } from "../../core/document/families.js";
import { AppNode, type NodeFamily } from "../base.js";
import type { EmitContext, EmitOutputs } from "../codegen/context.js";
import { ColorSocket, ScalarSocket, SurfaceSocket, VectorSocket } from "../sockets.js";

/** Shader-family nodes: they build a material's surface from the shading inputs. */
class ShaderNode extends AppNode {
  static override nodeFamily(): NodeFamily {
    return GraphFamily.SHADER;
  }
}

export class ShdOutput extends ShaderNode {
  static override outputOf = GraphFamily.SHADER;
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ShdOutput",
      uiName: "Material Output",
      description: "The surface this material shades with. Each material uses one Material Output node.",
      inputs: { surface: new SurfaceSocket("in", { uiName: "Surface", description: "The final surface" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { result: ctx.input("surface") };
  }
}
nodegraph.registerNodeType(ShdOutput);

/** Placeholder for phase 5's principled surface; enough inputs to exercise the codegen. */
export class ShdPrincipled extends ShaderNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ShdPrincipled",
      uiName: "Principled Surface",
      description: "A physically based surface: a base color, roughness, metallic and emission",
      inputs: {
        baseColor: new ColorSocket("in", { uiName: "Base color", description: "The surface's color" }, [0.8, 0.8, 0.8]),
        roughness: new ScalarSocket("in", { uiName: "Roughness", description: "0 is a mirror, 1 is fully matte" }, 0.5),
        metallic: new ScalarSocket("in", { uiName: "Metallic", description: "0 is a dielectric such as plastic, 1 is a metal" }, 0),
        emission: new ColorSocket("in", { uiName: "Emission", description: "Light the surface gives off" }, [0, 0, 0]),
      },
      outputs: { surface: new SurfaceSocket("out", { uiName: "Surface", description: "The surface" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const bc = `clamp(${ctx.input("baseColor")}, vec3f(0.0), vec3f(1.0))`;
    const r = `clamp(${ctx.input("roughness")}, 0.0, 1.0)`;
    const m = `clamp(${ctx.input("metallic")}, 0.0, 1.0)`;
    const e = `max(${ctx.input("emission")}, vec3f(0.0))`;
    return { surface: ctx.temp(`Surface(${bc}, ${r}, ${m}, ${e})`) };
  }
}
nodegraph.registerNodeType(ShdPrincipled);

export class ShdGeometry extends ShaderNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ShdGeometry",
      uiName: "Geometry",
      description: "Where the surface is being shaded, and which way it faces",
      outputs: {
        position: new VectorSocket("out", { uiName: "Position", description: "The shaded point, in world space" }),
        local: new VectorSocket("out", { uiName: "Local position", description: "The shaded point in the space of the shape's Set Material node" }),
        normal: new VectorSocket("out", { uiName: "Normal", description: "The surface normal, a unit vector" }),
        view: new VectorSocket("out", { uiName: "View", description: "Unit vector from the point toward the camera" }),
      },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { position: `${ctx.si}.P`, local: `${ctx.si}.Plocal`, normal: `${ctx.si}.N`, view: `${ctx.si}.V` };
  }
}
nodegraph.registerNodeType(ShdGeometry);
