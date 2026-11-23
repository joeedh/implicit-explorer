import { EnumProperty, nodegraph } from "../../../pathux_core.js";
import type { EmitContext, EmitOutputs } from "../../codegen/context.js";
import { ScalarSocket, VectorSocket } from "../../sockets.js";
import { NOISE_COST, noiseHelper } from "./noise_wgsl.js";
import { ShaderNode } from "./base.js";

export enum NoiseKind {
  GRADIENT,
  VALUE,
}

export class TexNoise extends ShaderNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "TexNoise",
      uiName: "Noise",
      description: "A random texture that varies smoothly in space, from 0 to 1",
      inputs: {
        vector: new VectorSocket("in", {
          uiName: "Vector",
          description:
            "Where to sample the noise. Unlinked, it's the local position, so the texture moves with a shape " +
            "whose Set Material comes before its Transform",
          noDefault: true,
        }),
        scale: new ScalarSocket("in", { uiName: "Scale", description: "How many features fit in one unit of distance" }, 5),
        detail: new ScalarSocket("in", { uiName: "Detail", description: "How many layers of finer noise to add, from 1 to 8" }, 2),
        roughness: new ScalarSocket("in", { uiName: "Roughness", description: "How strong each finer layer is next to the one before, from 0 to 1" }, 0.5),
        lacunarity: new ScalarSocket("in", { uiName: "Lacunarity", description: "How much finer each layer is than the one before, from 1 to 8" }, 2),
      },
      outputs: { value: new ScalarSocket("out", { uiName: "Value", description: "The noise, from 0 to 1" }) },
      props: {
        kind: new EnumProperty(NoiseKind.GRADIENT, { Gradient: NoiseKind.GRADIENT, Value: NoiseKind.VALUE })
          .setUIName("Kind")
          .setDescription("Gradient noise looks more natural; Value noise is blockier, with stronger contrast"),
      },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const fn = noiseHelper(ctx, ctx.constant("kind") === NoiseKind.VALUE ? "value" : "gradient");
    ctx.cost(NOISE_COST);
    const p = ctx.linked("vector") ? ctx.input("vector") : `${ctx.si}.Plocal`;
    const args = ["detail", "roughness", "lacunarity"].map((k) => ctx.input(k)).join(", ");
    return { value: ctx.temp(`clamp(${fn}(${p} * ${ctx.input("scale")}, ${args}), 0.0, 1.0)`) };
  }
}
nodegraph.registerNodeType(TexNoise);
