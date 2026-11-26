import { FloatProperty, IntProperty, nodegraph } from "../../../pathux_core.js";
import { GraphFamily } from "../../../core/document/families.js";
import type { EmitContext, EmitOutputs } from "../../codegen/context.js";
import { ScalarSocket, SdfSocket, VectorSocket } from "../../sockets.js";
import { ImplicitNode } from "./base.js";

export class ImpOutput extends ImplicitNode {
  static override outputOf = GraphFamily.IMPLICIT;
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpOutput",
      uiName: "Output",
      description: "The shape the renderer draws. The implicit graph uses one Output node.",
      inputs: { shape: new SdfSocket("in", { uiName: "Shape", description: "The final shape" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { result: ctx.input("shape") };
  }
}
nodegraph.registerNodeType(ImpOutput);

export class ImpSetMaterial extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpSetMaterial",
      uiName: "Set Material",
      description: "Gives a shape a material. Texture coordinates for the material are taken in this node's space.",
      inputs: { shape: new SdfSocket("in", { uiName: "Shape", description: "The shape to give the material" }) },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The shape, with its material set" }) },
      props: {
        material: new IntProperty(1).setUIName("Material").setDescription("The material's id. Pick it by name in the Node panel. 0 is the first material").setRange(0, 1 << 20),
      },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const h = ctx.input("shape");
    // the id is a live parameter, but a compile runs on every edit, so this stays current
    const id = Math.max(0, Math.trunc(Number(ctx.read("material"))));
    if (id !== 0 && !ctx.materialIds.has(id)) {
      ctx.warn(`There is no material with id ${id}; the first material is used instead`);
    }
    return { shape: ctx.temp(`SdfHit(${h}.d, ${h}.near, u32(max(${ctx.param("material")}, 0.0)), ${ctx.p})`) };
  }
}
nodegraph.registerNodeType(ImpSetMaterial);

export class ImpPosition extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpPosition",
      uiName: "Position",
      description: "The point being evaluated, in the space of the nodes downstream of it",
      outputs: { position: new VectorSocket("out", { uiName: "Position", description: "The current point" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { position: ctx.p };
  }
  override readsPoint(): boolean {
    return true;
  }
}
nodegraph.registerNodeType(ImpPosition);

export class ImpDisplace extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpDisplace",
      uiName: "Displace",
      description:
        "Pushes a shape's surface in or out by an amount, usually computed by an Expression from Position. " +
        "Positive amounts shrink the shape, negative ones grow it",
      inputs: {
        shape: new SdfSocket("in", { uiName: "Shape", description: "The shape to displace" }),
        amount: new ScalarSocket("in", { uiName: "Amount", description: "How far to move the surface at this point" }, 0),
      },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The displaced shape" }) },
      props: {
        steepness: new FloatProperty(1)
          .setUIName("Steepness")
          .setDescription(
            "The most the amount changes per unit of distance. Too low a value makes holes and speckles; " +
              "too high a value only slows rendering. An Expression's Lipschitz setting is a good value"
          )
          .setRange(0, 1000)
          .noUnits(),
      },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const h = ctx.input("shape");
    const l = `(1.0 + max(${ctx.param("steepness")}, 0.0))`;
    ctx.scalesDistance();
    const amount = ctx.temp(ctx.input("amount"));
    return { shape: ctx.temp(`SdfHit((${h}.d + ${amount}) / ${l}, ${h}.near + ${amount}, ${h}.mat, ${h}.plocal)`) };
  }
}
nodegraph.registerNodeType(ImpDisplace);
