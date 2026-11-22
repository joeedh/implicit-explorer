import { nodegraph } from "../../../pathux_core.js";
import type { EmitContext, EmitOutputs } from "../../codegen/context.js";
import { ScalarSocket, SdfSocket } from "../../sockets.js";
import { ImplicitNode } from "./base.js";

/*
 * CSG operators. The material and local point come from the operand whose surface forms
 * the result's boundary; for Subtract that makes the cut face take the cutter's material.
 * The helpers (sdf_min, sdf_max, sdf_sub and the smooth ones) live in codegen/prelude.ts.
 */

interface CombineSpec {
  typeName: string;
  uiName: string;
  description: string;
  a: string;
  b: string;
  out: string;
  /** Prelude helper; smooth ones take the blend size as a third argument. */
  helper: string;
  smooth: boolean;
}

function combineNode(spec: CombineSpec) {
  class Combine extends ImplicitNode {
    static override graphDef(): nodegraph.NodeDef {
      const inputs: NonNullable<nodegraph.NodeDef["inputs"]> = {
        a: new SdfSocket("in", { uiName: "A", description: spec.a }),
        b: new SdfSocket("in", { uiName: "B", description: spec.b }),
      };
      if (spec.smooth) {
        inputs.blend = new ScalarSocket("in", { uiName: "Blend", description: "Size of the rounded region where the shapes meet" }, 0.25);
      }
      return {
        typeName: spec.typeName,
        uiName: spec.uiName,
        description: spec.description,
        inputs,
        outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: spec.out }) },
      };
    }
    override emit(ctx: EmitContext): EmitOutputs {
      const args = [ctx.input("a"), ctx.input("b")];
      if (spec.smooth) {
        args.push(ctx.input("blend"));
      }
      return { shape: ctx.temp(`${spec.helper}(${args.join(", ")})`) };
    }
  }
  Object.defineProperty(Combine, "name", { value: spec.typeName });
  nodegraph.registerNodeType(Combine);
  return Combine;
}

export const ImpUnion = combineNode({
  typeName: "ImpUnion",
  uiName: "Union",
  description: "Combines two shapes into one",
  a: "First shape",
  b: "Second shape",
  out: "Both shapes together",
  helper: "sdf_min",
  smooth: false,
});

export const ImpIntersect = combineNode({
  typeName: "ImpIntersect",
  uiName: "Intersect",
  description: "Keeps only the part where two shapes overlap",
  a: "First shape",
  b: "Second shape",
  out: "The overlap of the two shapes",
  helper: "sdf_max",
  smooth: false,
});

export const ImpSubtract = combineNode({
  typeName: "ImpSubtract",
  uiName: "Subtract",
  description: "Cuts shape B out of shape A. The cut faces take B's material",
  a: "The shape to cut into",
  b: "The shape to cut away",
  out: "A with B cut out of it",
  helper: "sdf_sub",
  smooth: false,
});

export const ImpSmoothUnion = combineNode({
  typeName: "ImpSmoothUnion",
  uiName: "Smooth Union",
  description: "Combines two shapes, blending them together where they meet",
  a: "First shape",
  b: "Second shape",
  out: "The blended shapes",
  helper: "sdf_smin",
  smooth: true,
});

export const ImpSmoothIntersect = combineNode({
  typeName: "ImpSmoothIntersect",
  uiName: "Smooth Intersect",
  description: "Keeps the part where two shapes overlap, with rounded edges where their surfaces cross",
  a: "First shape",
  b: "Second shape",
  out: "The rounded overlap",
  helper: "sdf_smax",
  smooth: true,
});

export const ImpSmoothSubtract = combineNode({
  typeName: "ImpSmoothSubtract",
  uiName: "Smooth Subtract",
  description: "Cuts shape B out of shape A, rounding the edges of the cut",
  a: "The shape to cut into",
  b: "The shape to cut away",
  out: "A with B cut out of it",
  helper: "sdf_ssub",
  smooth: true,
});
