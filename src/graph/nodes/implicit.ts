import { IntProperty, Vec3Property, nodegraph } from "../../pathux_core.js";
import { GraphFamily } from "../../core/document/families.js";
import { AppNode, type NodeFamily } from "../base.js";
import type { EmitContext, EmitOutputs } from "../codegen/context.js";
import { ScalarSocket, SdfSocket, VectorSocket } from "../sockets.js";

/** Implicit-family nodes; the shape-building half of the app. */
class ImplicitNode extends AppNode {
  static override nodeFamily(): NodeFamily {
    return GraphFamily.IMPLICIT;
  }
}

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

export class ImpSphere extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpSphere",
      uiName: "Sphere",
      description: "A sphere centered on the origin. Move it with a Transform node.",
      inputs: { radius: new ScalarSocket("in", { uiName: "Radius", description: "Distance from the center to the surface" }, 1) },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The sphere" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const r = ctx.input("radius");
    return { shape: ctx.temp(`SdfHit(length(${ctx.p}) - ${r}, 0u, ${ctx.p})`) };
  }
}
nodegraph.registerNodeType(ImpSphere);

export class ImpBox extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpBox",
      uiName: "Box",
      description: "A box centered on the origin, with optionally rounded edges",
      inputs: {
        size: new VectorSocket("in", { uiName: "Half size", description: "Distance from the center to each face, per axis" }, [1, 1, 1]),
        rounding: new ScalarSocket("in", { uiName: "Rounding", description: "Radius of the rounded edges; 0 gives sharp edges" }, 0),
      },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The box" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const b = ctx.input("size");
    const r = ctx.temp(`max(${ctx.input("rounding")}, 0.0)`);
    const q = ctx.temp(`abs(${ctx.p}) - ${b} + vec3f(${r})`);
    const d = `length(max(${q}, vec3f(0.0))) + min(max(${q}.x, max(${q}.y, ${q}.z)), 0.0) - ${r}`;
    return { shape: ctx.temp(`SdfHit(${d}, 0u, ${ctx.p})`) };
  }
}
nodegraph.registerNodeType(ImpBox);

export class ImpUnion extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpUnion",
      uiName: "Union",
      description: "Combines two shapes into one",
      inputs: {
        a: new SdfSocket("in", { uiName: "A", description: "First shape" }),
        b: new SdfSocket("in", { uiName: "B", description: "Second shape" }),
      },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "Both shapes together" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { shape: ctx.temp(`sdf_min(${ctx.input("a")}, ${ctx.input("b")})`) };
  }
}
nodegraph.registerNodeType(ImpUnion);

export class ImpSmoothUnion extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpSmoothUnion",
      uiName: "Smooth Union",
      description: "Combines two shapes, blending them together where they meet",
      inputs: {
        a: new SdfSocket("in", { uiName: "A", description: "First shape" }),
        b: new SdfSocket("in", { uiName: "B", description: "Second shape" }),
        blend: new ScalarSocket("in", { uiName: "Blend", description: "Size of the blended region" }, 0.25),
      },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The blended shapes" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    return { shape: ctx.temp(`sdf_smin(${ctx.input("a")}, ${ctx.input("b")}, ${ctx.input("blend")})`) };
  }
}
nodegraph.registerNodeType(ImpSmoothUnion);

const DEG = Math.PI / 180;

/** Rows of R = Rz * Ry * Rx for Euler angles in degrees, laid out as three vec4f. */
export function rotationRows(euler: readonly number[]): number[] {
  const [cx, cy, cz] = euler.map((a) => Math.cos(a * DEG));
  const [sx, sy, sz] = euler.map((a) => Math.sin(a * DEG));
  return [
    cy * cz, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx, 0,
    cy * sz, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx, 0,
    -sy, cy * sx, cy * cx, 0,
  ];
}

export class ImpTransform extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpTransform",
      uiName: "Transform",
      description: "Moves, rotates and scales a shape",
      inputs: {
        shape: new SdfSocket("in", { uiName: "Shape", description: "The shape to transform" }),
        translate: new VectorSocket("in", { uiName: "Translate", description: "Where the shape's origin moves to" }),
      },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The transformed shape" }) },
      props: {
        rotate: new Vec3Property([0, 0, 0])
          .setUIName("Rotate")
          .setDescription("Rotation in degrees about X, then Y, then Z")
          .noUnits(),
        scale: new Vec3Property([1, 1, 1])
          .setUIName("Scale")
          .setDescription("Scale per axis. Unequal scales make the distance an underestimate, which slows rendering")
          .noUnits(),
      },
    };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    // Packed: the rows of R as mat3 columns (giving R^T), then 1/scale and the distance factor.
    const i = ctx.packed(4, () => {
      const scale = Array.from(ctx.read("scale") as ArrayLike<number>);
      const safe = scale.map((s) => (s < 0 ? -1 : 1) * Math.max(Math.abs(s), 1e-4));
      const minScale = Math.min(...safe.map(Math.abs));
      return [...rotationRows(Array.from(ctx.read("rotate") as ArrayLike<number>)), ...safe.map((s) => 1 / s), minScale];
    });
    const local = `(mat3x3f(params[${i}].xyz, params[${i + 1}].xyz, params[${i + 2}].xyz) * (${ctx.p} - ${ctx.input("translate")})) * params[${i + 3}].xyz`;
    const q = ctx.temp(local);
    const h = ctx.sdfAt("shape", q);
    return { shape: ctx.temp(`SdfHit(${h}.d * params[${i + 3}].w, ${h}.mat, ${h}.plocal)`) };
  }
}
nodegraph.registerNodeType(ImpTransform);

export class ImpSetMaterial extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpSetMaterial",
      uiName: "Set Material",
      description: "Gives a shape a material. Texture coordinates for the material are taken in this node's space.",
      inputs: { shape: new SdfSocket("in", { uiName: "Shape", description: "The shape to give the material" }) },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The shape, with its material set" }) },
      props: {
        material: new IntProperty(1).setUIName("Material").setDescription("Id of the material, as shown in the material list").setRange(0, 1 << 20),
      },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const h = ctx.input("shape");
    return { shape: ctx.temp(`SdfHit(${h}.d, u32(max(${ctx.param("material")}, 0.0)), ${ctx.p})`) };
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
}
nodegraph.registerNodeType(ImpPosition);

