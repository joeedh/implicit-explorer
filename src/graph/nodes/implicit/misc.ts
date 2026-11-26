import { FloatProperty, IntProperty, nodegraph } from "../../../pathux_core.js";
import { GraphFamily } from "../../../core/document/families.js";
import { bound, safeBound, type Bound } from "../../codegen/bounds.js";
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
  override bounds(): Record<string, Bound> {
    return { position: bound(() => 1) };
  }
}
nodegraph.registerNodeType(ImpPosition);

/** Rounds a bound up past the f32 rounding of the values it was computed from. */
const ROUND_UP = 1 + 1e-5;

export class ImpDisplace extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpDisplace",
      uiName: "Displace",
      description:
        "Pushes a shape's surface in or out by an amount, often a noise or an Expression of Position. " +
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
            "Only used when the app can't work out how fast Amount changes, as for an Expression: then set it to the most " +
              "Amount changes per unit of distance. Too low a value makes holes and speckles; too high a value only slows rendering"
          )
          .setRange(0, 1000)
          .noUnits(),
      },
    };
  }
  static override varyingInputs = ["amount"];

  /**
   * With Amount's slope bound L known, f = d + a scaled by 1 + L is a safe distance; with its
   * magnitude bound M too, d − M (outside) or d + M (inside) is one as well, so far from the
   * surface the march takes full steps (plan 0009, Uses). Otherwise Steepness stands in for L.
   */
  override emit(ctx: EmitContext): EmitOutputs {
    const h = ctx.input("shape");
    const b = ctx.bound("amount");
    if (!b.varies) {
      const amount = ctx.temp(ctx.input("amount"));
      return { shape: ctx.temp(`SdfHit(${h}.d + ${amount}, ${h}.near + ${amount}, ${h}.mat, ${h}.plocal)`) };
    }
    const { L, M } = b;
    if (L === undefined) {
      ctx.warn("How fast Amount changes isn't known here, so Steepness is used; set it to the most Amount changes per unit");
      const l = `(1.0 + max(${ctx.param("steepness")}, 0.0))`;
      ctx.scalesDistance();
      const amount = ctx.temp(ctx.input("amount"));
      return { shape: ctx.temp(`SdfHit((${h}.d + ${amount}) / ${l}, ${h}.near + ${amount}, ${h}.mat, ${h}.plocal)`) };
    }
    ctx.scalesDistance();
    const fn = M !== undefined ? ctx.inputFunction("amount") : undefined;
    if (fn !== undefined) {
      return { shape: this.lazy(ctx, h, fn, L, M!) };
    }
    const amount = ctx.temp(ctx.input("amount"));
    const k = ctx.packed(1, () => [safeBound(L() * ROUND_UP), M === undefined ? 0 : safeBound(M() * ROUND_UP), 0, 0]);
    const f = ctx.temp(`${h}.d + ${amount}`);
    const g = ctx.temp(`${f} / (1.0 + params[${k}].x)`);
    const d = M === undefined ? g : `select(min(${g}, ${h}.d + params[${k}].y), max(${g}, ${h}.d - params[${k}].y), ${f} >= 0.0)`;
    return { shape: ctx.temp(`SdfHit(${d}, ${h}.near + ${amount}, ${h}.mat, ${h}.plocal)`) };
  }

  /**
   * With L and M known, |d| ≥ M·(2 + L)/L makes d ∓ M the answer whatever the amount is: the
   * scaled branch can't reach past it. So the amount, in a function of its own, is evaluated
   * only nearer than that, and the field is the same as evaluating it everywhere.
   */
  private lazy(ctx: EmitContext, h: string, fn: string, L: () => number, M: () => number): string {
    const k = ctx.packed(1, () => {
      const l = safeBound(L() * ROUND_UP);
      const m = safeBound(M() * ROUND_UP);
      return [l, m, l > 0 ? safeBound(((m * (2 + l)) / l) * ROUND_UP) : 1e30, 0];
    });
    const P = `params[${k}]`;
    const [d, near, a, f, g] = ["dd", "dn", "da", "df", "dg"].map((n) => ctx.uniqueName(n));
    ctx.line(`var ${d} = select(${h}.d + ${P}.y, ${h}.d - ${P}.y, ${h}.d >= 0.0);`);
    ctx.line(`var ${near} = select(${h}.near + ${P}.y, ${h}.near - ${P}.y, ${h}.d >= 0.0);`);
    ctx.line(`if (abs(${h}.d) < ${P}.z) {`);
    ctx.line(`  let ${a} = ${fn}(${ctx.p});`);
    ctx.line(`  let ${f} = ${h}.d + ${a};`);
    ctx.line(`  let ${g} = ${f} / (1.0 + ${P}.x);`);
    ctx.line(`  ${d} = select(min(${g}, ${h}.d + ${P}.y), max(${g}, ${h}.d - ${P}.y), ${f} >= 0.0);`);
    ctx.line(`  ${near} = ${h}.near + ${a};`);
    ctx.line("}");
    return ctx.temp(`SdfHit(${d}, ${near}, ${h}.mat, ${h}.plocal)`);
  }
}
nodegraph.registerNodeType(ImpDisplace);
