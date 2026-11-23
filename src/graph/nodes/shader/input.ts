import { Vec3Property, nodegraph } from "../../../pathux_core.js";
import type { EmitContext, EmitOutputs } from "../../codegen/context.js";
import { ColorSocket, VectorSocket } from "../../sockets.js";
import { ShaderNode } from "./base.js";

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
        view: new VectorSocket("out", { uiName: "View", description: "Unit vector from the point toward the camera. For light that bounced, toward where it goes next: the surface that shows its reflection" }),
      },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { position: `${ctx.si}.P`, local: `${ctx.si}.Plocal`, normal: `${ctx.si}.N`, view: `${ctx.si}.V` };
  }
}
nodegraph.registerNodeType(ShdGeometry);

export class ShdColor extends ShaderNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ShdColor",
      uiName: "Color",
      description: "A color you set, for feeding several inputs at once",
      outputs: { color: new ColorSocket("out", { uiName: "Color", description: "The color" }) },
      props: {
        value: new Vec3Property([0.8, 0.8, 0.8]).setUIName("Color").setDescription("The color this node outputs").noUnits().setIsColor(),
      },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { color: ctx.param("value") };
  }
}
nodegraph.registerNodeType(ShdColor);
