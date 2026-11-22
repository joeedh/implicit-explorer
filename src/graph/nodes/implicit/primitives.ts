import { nodegraph } from "../../../pathux_core.js";
import type { EmitContext, EmitOutputs } from "../../codegen/context.js";
import { ScalarSocket, SdfSocket, VectorSocket } from "../../sockets.js";
import { ImplicitNode } from "./base.js";

/*
 * Primitive shapes, all centered on the origin (a Transform node moves them). Every
 * distance here is exact, so each one is 1-Lipschitz. Sizes are clamped to >= 0 in WGSL,
 * since a socket can be driven below zero by a link.
 */

function hit(ctx: EmitContext, d: string): EmitOutputs {
  return { shape: ctx.temp(`SdfHit(${d}, 0u, ${ctx.p})`) };
}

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
    return hit(ctx, `length(${ctx.p}) - ${ctx.input("radius")}`);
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
    const b = ctx.temp(`max(${ctx.input("size")}, vec3f(0.0))`);
    const r = ctx.temp(`clamp(${ctx.input("rounding")}, 0.0, min(${b}.x, min(${b}.y, ${b}.z)))`);
    const q = ctx.temp(`abs(${ctx.p}) - ${b} + vec3f(${r})`);
    return hit(ctx, `length(max(${q}, vec3f(0.0))) + min(max(${q}.x, max(${q}.y, ${q}.z)), 0.0) - ${r}`);
  }
}
nodegraph.registerNodeType(ImpBox);

export class ImpTorus extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpTorus",
      uiName: "Torus",
      description: "A ring lying in the XZ plane, centered on the origin",
      inputs: {
        major: new ScalarSocket("in", { uiName: "Ring radius", description: "Distance from the center to the middle of the tube" }, 1),
        minor: new ScalarSocket("in", { uiName: "Tube radius", description: "Radius of the tube" }, 0.25),
      },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The torus" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const p = ctx.p;
    const q = ctx.temp(`vec2f(length(${p}.xz) - max(${ctx.input("major")}, 0.0), ${p}.y)`);
    return hit(ctx, `length(${q}) - max(${ctx.input("minor")}, 0.0)`);
  }
}
nodegraph.registerNodeType(ImpTorus);

export class ImpCylinder extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpCylinder",
      uiName: "Cylinder",
      description: "An upright cylinder along the Y axis, centered on the origin, with optionally rounded edges",
      inputs: {
        radius: new ScalarSocket("in", { uiName: "Radius", description: "Radius of the cylinder" }, 0.5),
        height: new ScalarSocket("in", { uiName: "Half height", description: "Distance from the center to each flat end" }, 1),
        rounding: new ScalarSocket("in", { uiName: "Rounding", description: "Radius of the rounded edges; 0 gives sharp edges" }, 0),
      },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The cylinder" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const p = ctx.p;
    const ra = ctx.temp(`max(${ctx.input("radius")}, 0.0)`);
    const h = ctx.temp(`max(${ctx.input("height")}, 0.0)`);
    const r = ctx.temp(`clamp(${ctx.input("rounding")}, 0.0, min(${ra}, ${h}))`);
    const q = ctx.temp(`vec2f(length(${p}.xz), abs(${p}.y)) - vec2f(${ra}, ${h}) + vec2f(${r})`);
    return hit(ctx, `length(max(${q}, vec2f(0.0))) + min(max(${q}.x, ${q}.y), 0.0) - ${r}`);
  }
}
nodegraph.registerNodeType(ImpCylinder);

export class ImpCapsule extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpCapsule",
      uiName: "Capsule",
      description: "A cylinder with round ends, along the Y axis and centered on the origin",
      inputs: {
        height: new ScalarSocket("in", { uiName: "Half height", description: "Distance from the center to the middle of each round end" }, 0.5),
        radius: new ScalarSocket("in", { uiName: "Radius", description: "Radius of the capsule" }, 0.5),
      },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The capsule" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const p = ctx.p;
    const h = ctx.temp(`max(${ctx.input("height")}, 0.0)`);
    const q = ctx.temp(`vec3f(${p}.x, ${p}.y - clamp(${p}.y, -${h}, ${h}), ${p}.z)`);
    return hit(ctx, `length(${q}) - max(${ctx.input("radius")}, 0.0)`);
  }
}
nodegraph.registerNodeType(ImpCapsule);

export class ImpPlane extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpPlane",
      uiName: "Plane",
      description: "An endless flat ground: everything below the plane is solid",
      inputs: {
        normal: new VectorSocket("in", { uiName: "Up", description: "The direction the plane faces. A zero vector faces +Y" }, [0, 1, 0]),
        offset: new ScalarSocket("in", { uiName: "Offset", description: "How far the plane sits from the origin, along Up" }, 0),
      },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The plane" }) },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const n = ctx.temp(ctx.input("normal"));
    const l = ctx.temp(`length(${n})`);
    const nn = ctx.temp(`select(vec3f(0.0, 1.0, 0.0), ${n} / max(${l}, 1e-30), ${l} > 1e-6)`);
    return hit(ctx, `dot(${ctx.p}, ${nn}) - ${ctx.input("offset")}`);
  }
}
nodegraph.registerNodeType(ImpPlane);
