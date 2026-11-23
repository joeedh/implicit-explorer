import { nodegraph } from "../../../pathux_core.js";
import { GraphFamily } from "../../../core/document/families.js";
import type { EmitContext, EmitOutputs } from "../../codegen/context.js";
import { SurfaceSocket } from "../../sockets.js";
import { ShaderNode } from "./base.js";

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
