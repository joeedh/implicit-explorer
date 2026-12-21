import { BoolProperty, EnumProperty, FloatProperty, Vec3Property, nodegraph } from "../../../pathux_core.js";
import type { EmitContext, EmitOutputs } from "../../codegen/context.js";
import { ScalarSocket, SdfSocket, VectorSocket } from "../../sockets.js";
import { ImplicitNode } from "./base.js";

/*
 * Domain operators: each evaluates its child shape at a transformed point, through
 * ctx.sdfAt, which gives the child its own WGSL function. Operators that stretch space
 * divide the child's distance by a bound L on how much they stretch it, so the result
 * stays a lower bound on the true distance. The bounds and why they hold over a whole
 * march step are in docs/plans/0003-nodes-and-preview.md (Domain operators).
 */

const DEG = Math.PI / 180;

function reachProp(axis: string) {
  return new FloatProperty(3)
    .setUIName("Reach")
    .setDescription(
      `How far the shape extends from the ${axis} axis. Smaller renders faster away from the shape; ` +
        "too small cuts parts of the shape off"
    )
    .setRange(0, 1e6)
    .noUnits();
}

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
    // Packed: the rows of R as mat3 columns (giving R^T), then 1/scale and the distance factor,
    // the smallest scale. The first row's w is the largest, for the unscaled distance.
    const i = ctx.packed(4, () => {
      const scale = Array.from(ctx.read("scale") as ArrayLike<number>);
      const safe = scale.map((s) => (s < 0 ? -1 : 1) * Math.max(Math.abs(s), 1e-4));
      const minScale = Math.min(...safe.map(Math.abs));
      const rows = rotationRows(Array.from(ctx.read("rotate") as ArrayLike<number>));
      rows[3] = Math.max(...safe.map(Math.abs));
      return [...rows, ...safe.map((s) => 1 / s), minScale];
    });
    // A uniform scale leaves near and d alike. Whether it's uniform is part of the code.
    const sizes = Array.from(ctx.read("scale") as ArrayLike<number>).map(Math.abs);
    const uniform = sizes.every((v) => v === sizes[0]);
    if (!uniform) {
      ctx.scalesDistance();
    }
    const local = `(mat3x3f(params[${i}].xyz, params[${i + 1}].xyz, params[${i + 2}].xyz) * (${ctx.p} - ${ctx.input("translate")})) * params[${i + 3}].xyz`;
    const q = ctx.temp(local);
    const h = ctx.sdfAt("shape", q);
    return { shape: ctx.temp(`SdfHit(${h}.d * params[${i + 3}].w, ${h}.near * params[${uniform ? i + 3 : i}].w, ${h}.mat, ${h}.plocal)`) };
  }
}
nodegraph.registerNodeType(ImpTransform);

/** Unlimited repetition, as a count; large enough that clamp never bites. */
const UNLIMITED = 1e9;

/**
 * Repeat's packed block: spacing, 1/spacing and the cell limit, one vec4f each. An axis
 * with spacing <= 0 packs zeros, which folds nothing (round(p * 0) = 0), so no branch and
 * no infinity reaches the shader.
 */
export function packRepeat(spacing: readonly number[], count: readonly number[]): number[] {
  const s = [0, 1, 2].map((a) => (spacing[a] > 0 ? spacing[a] : 0));
  const inv = s.map((v) => (v > 0 ? 1 / v : 0));
  const lim = [0, 1, 2].map((a) => {
    const n = Math.round(count[a] ?? 0);
    return n >= 1 ? n : UNLIMITED;
  });
  return [...s, 0, ...inv, 0, ...lim, 0];
}

export class ImpRepeat extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpRepeat",
      uiName: "Repeat",
      description: "Repeats a shape on a grid. Each copy should fit inside its own cell, or copies get cut off",
      inputs: { shape: new SdfSocket("in", { uiName: "Shape", description: "The shape to repeat; the copy at the origin is the original" }) },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The repeated shape" }) },
      props: {
        spacing: new Vec3Property([2, 0, 2])
          .setUIName("Spacing")
          .setDescription("Distance between copies along each axis. 0 doesn't repeat along that axis")
          .noUnits(),
        count: new Vec3Property([0, 0, 0])
          .setUIName("Copies each side")
          .setDescription("How many copies on each side of the original, per axis. 0 repeats without end")
          .noUnits(),
        neighbors: new BoolProperty(true)
          .setUIName("Check neighbors")
          .setDescription(
            "Also look at the neighboring cells, which gives correct results for shapes that aren't centered in their cell. " +
              "Costs up to 8 evaluations of the shape; turn it off only for shapes centered in their cell"
          ),
      },
    };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    const i = ctx.packed(3, () =>
      packRepeat(Array.from(ctx.read("spacing") as ArrayLike<number>), Array.from(ctx.read("count") as ArrayLike<number>))
    );
    const s = `params[${i}].xyz`;
    const lim = `params[${i + 2}].xyz`;
    const p = ctx.p;
    const cell = ctx.temp(`clamp(round(${p} * params[${i + 1}].xyz), -${lim}, ${lim})`);

    // Which axes repeat decides how many neighbor cells there are, so it's part of the code.
    const spacing = Array.from(ctx.constant("spacing") as ArrayLike<number>);
    const axes = [0, 1, 2].filter((a) => spacing[a] > 0);
    if (!ctx.constant("neighbors") || axes.length === 0) {
      return { shape: ctx.sdfAt("shape", ctx.temp(`${p} - ${s} * ${cell}`)) };
    }

    // The neighbor on the side of the cell the point is in, per axis, kept inside the limit.
    const near = ctx.temp(`clamp(${cell} + sign(${p} * params[${i + 1}].xyz - ${cell}), -${lim}, ${lim})`);
    let result: string | undefined;
    for (let combo = 0; combo < 1 << axes.length; combo++) {
      const mask = [0, 0, 0];
      axes.forEach((a, bit) => (mask[a] = (combo >> bit) & 1));
      const c = combo === 0 ? cell : ctx.temp(`mix(${cell}, ${near}, vec3f(${mask.map((m) => `${m}.0`).join(", ")}))`);
      const h = ctx.sdfAt("shape", ctx.temp(`${p} - ${s} * ${c}`));
      result = result === undefined ? h : ctx.temp(`sdf_min(${result}, ${h})`);
    }
    return { shape: result! };
  }
}
nodegraph.registerNodeType(ImpRepeat);

export enum MirrorAxis {
  X,
  Y,
  Z,
}

export class ImpMirror extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpMirror",
      uiName: "Mirror",
      description: "Adds a shape's mirror image, for the cost of the shape alone. The part on the negative side of the mirror is replaced",
      inputs: { shape: new SdfSocket("in", { uiName: "Shape", description: "The shape to mirror. Only its part on the positive side of the axis is used" }) },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The shape and its mirror image" }) },
      props: {
        axis: new EnumProperty(MirrorAxis.X, { X: MirrorAxis.X, Y: MirrorAxis.Y, Z: MirrorAxis.Z })
          .setUIName("Axis")
          .setDescription("The axis to mirror along. The mirror goes through the origin, at a right angle to it"),
      },
    };
  }

  /** Folding space never moves two points further apart, so the distance needs no scaling. */
  override emit(ctx: EmitContext): EmitOutputs {
    const axis = ctx.constant("axis") as MirrorAxis;
    const parts = ["x", "y", "z"].map((c, i) => (i === axis ? `abs(${ctx.p}.${c})` : `${ctx.p}.${c}`));
    return { shape: ctx.sdfAt("shape", ctx.temp(`vec3f(${parts.join(", ")})`)) };
  }
}
nodegraph.registerNodeType(ImpMirror);

export class ImpTwist extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpTwist",
      uiName: "Twist",
      description: "Twists a shape around the Y axis. Strong twists slow rendering down",
      inputs: {
        shape: new SdfSocket("in", { uiName: "Shape", description: "The shape to twist" }),
        angle: new ScalarSocket("in", { uiName: "Degrees per unit", description: "How far the shape turns for each unit along Y" }, 45),
      },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The twisted shape" }) },
      props: { reach: reachProp("Y") },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const p = ctx.p;
    const k = ctx.temp(`radians(${ctx.input("angle")})`);
    const c = ctx.temp(`cos(${k} * ${p}.y)`);
    const s = ctx.temp(`sin(${k} * ${p}.y)`);
    const h = ctx.sdfAt("shape", ctx.temp(`vec3f(${c} * ${p}.x - ${s} * ${p}.z, ${p}.y, ${s} * ${p}.x + ${c} * ${p}.z)`));
    // The Jacobian's norm, u + sqrt(1 + u^2) with u = |k| r / 2, is at most 1 + |k| r.
    ctx.scalesDistance();
    return { shape: ctx.temp(`sdf_warp(${h}, abs(${k}), length(${p}.xz), max(${ctx.param("reach")}, 0.0))`) };
  }
}
nodegraph.registerNodeType(ImpTwist);

export class ImpBend extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpBend",
      uiName: "Bend",
      description: "Bends a shape along the X axis, curling it in the XY plane. Strong bends slow rendering down",
      inputs: {
        shape: new SdfSocket("in", { uiName: "Shape", description: "The shape to bend" }),
        angle: new ScalarSocket("in", { uiName: "Degrees per unit", description: "How far the shape curls for each unit along X" }, 20),
      },
      outputs: { shape: new SdfSocket("out", { uiName: "Shape", description: "The bent shape" }) },
      props: { reach: reachProp("Z") },
    };
  }
  override emit(ctx: EmitContext): EmitOutputs {
    const p = ctx.p;
    const k = ctx.temp(`radians(${ctx.input("angle")})`);
    const c = ctx.temp(`cos(${k} * ${p}.x)`);
    const s = ctx.temp(`sin(${k} * ${p}.x)`);
    const h = ctx.sdfAt("shape", ctx.temp(`vec3f(${c} * ${p}.x - ${s} * ${p}.y, ${s} * ${p}.x + ${c} * ${p}.y, ${p}.z)`));
    // The Jacobian is R * [[1 - k y, 0], [k x, 1]], so its norm is at most 1 + |k| r.
    ctx.scalesDistance();
    return { shape: ctx.temp(`sdf_warp(${h}, abs(${k}), length(${p}.xy), max(${ctx.param("reach")}, 0.0))`) };
  }
}
nodegraph.registerNodeType(ImpBend);
