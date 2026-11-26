import { GraphFamily } from "../../../core/document/families.js";
import type { DualContext } from "../../codegen/context.js";
import type { nodegraph } from "../../../pathux_core.js";

/*
 * What the noise nodes' dual emitters share (plan 0008). A noise samples q = p · Scale, and its
 * gradient twin returns g = ∂n/∂q. With d[k] = ∂q/∂P_k the columns of q's derivative, the chain
 * rule is ∂n/∂P_k = g · d[k], which WGSL writes as the row vector product g * q.d.
 */

/** The dual of the point a noise samples, or undefined outside materials. */
export function dualPoint(ctx: DualContext): string | undefined {
  if (ctx.family !== GraphFamily.SHADER) {
    return undefined;
  }
  return ctx.temp(ctx.linked("vector") ? ctx.input("vector") : ctx.dual.local(ctx.si));
}

/** q = p · Scale as a D3 temp, with p from dualPoint. */
export function dualSample(ctx: DualContext, p: string): string {
  return ctx.temp(ctx.dual.call("mul", 3, p, ctx.dual.call("splat", 3, ctx.input("scale"))));
}

/** A D1 from a value and its gradient in q (g's WGSL is used once). */
export function chain(ctx: DualContext, value: string, g: string, q: string): string {
  return `${ctx.dual.struct(1)}(${value}, ${g} * ${q}.d)`;
}

/**
 * clamp(half ? 0.5 + 0.5 x : x, 0, 1) of the D1 named raw, as the nodes map their noise. The
 * derivative is 0 where the clamp holds, as in the clamp rule.
 */
export function mapped(ctx: DualContext, raw: string, half: boolean): string {
  const m = ctx.temp(half ? `0.5 + 0.5 * ${raw}.v` : `${raw}.v`);
  const k = half ? `0.5 * ${raw}.d` : `${raw}.d`;
  return ctx.temp(`${ctx.dual.struct(1)}(clamp(${m}, 0.0, 1.0), select(vec3f(0.0), ${k}, ${m} > 0.0 && ${m} < 1.0))`);
}

/** Warns about inputs the gradient treats as constant that change over space. */
export function warnConstant(ctx: DualContext, node: nodegraph.Node, names: readonly string[]): void {
  const varying = names.filter((k) => ctx.varying(k)).map((k) => node.inputs[k].defaultProp.uiname);
  if (varying.length > 0) {
    ctx.warn(`The gradient ignores how ${varying.join(" and ")} change${varying.length > 1 ? "" : "s"} over the surface`);
  }
}
