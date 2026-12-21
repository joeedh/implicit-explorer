import { BOOL, checkProgram, F32, vecType, VEC3, type ExprError, type ExprType, type ScriptExpr } from "../graph/expr/index.js";
import type { Range } from "./messages.js";
import { describe, type ExprFunction, type FieldExpr, type FieldValue, type Value, type WireValue } from "./values.js";

/*
 * Math on values that are only known in the shader. It builds up a tree, and the first node that
 * links it turns the whole tree into one Expression node (script.ts writes its script). The types
 * follow Expression scripts, whose own checker decides them.
 */

type NumType = FieldValue["type"];

/** Whether v is a number or vector that only the shader knows. */
export function isField(v: Value): v is FieldValue | WireValue {
  return v.kind === "field" || (v.kind === "wire" && v.type !== "sdf" && v.type !== "surface");
}

/** A value as part of a field's math, or undefined when it can't be. */
function operand(v: Value): { type: NumType; expr: FieldExpr } | undefined {
  switch (v.kind) {
    case "num":
      return { type: F32 as NumType, expr: { kind: "const", value: v } };
    case "vec":
      return { type: vecType("num", v.value.length) as NumType, expr: { kind: "const", value: v } };
    case "bool":
      return { type: BOOL as NumType, expr: { kind: "const", value: v } };
    case "wire":
      return isField(v) ? { type: (v.type === "float" ? F32 : VEC3) as NumType, expr: { kind: "wire", wire: v } } : undefined;
    case "field":
      return v;
    default:
      return undefined;
  }
}

const NOWHERE = { start: 0, end: 0 };
const nameOf = (i: number): ScriptExpr => ({ kind: "var", name: `arg${i}`, range: NOWHERE });

/** What an operation gives for operands of these types, or why it can't. The operands are named arg0, arg1... */
function typeOf(result: ScriptExpr, types: readonly ExprType[]): NumType | string {
  const errors: ExprError[] = [];
  const { resultType } = checkProgram({ lets: [], result }, new Map(types.map((t, i) => [`arg${i}`, t])), errors);
  return resultType !== undefined ? (resultType as NumType) : (errors[0]?.message ?? "These can't be combined");
}

/** An operation on values at least one of which is a field: the new field, or why it can't be. */
function operation(values: readonly Value[], range: Range, script: (args: ScriptExpr[]) => ScriptExpr, make: (args: FieldExpr[]) => FieldExpr): Value | string {
  const ops = values.map(operand);
  const bad = ops.indexOf(undefined);
  if (bad >= 0) {
    return `Math on values that change over space can't use ${describe(values[bad])}`;
  }
  const good = ops as { type: NumType; expr: FieldExpr }[];
  const type = typeOf(script(good.map((_, i) => nameOf(i))), good.map((o) => o.type));
  return typeof type === "string" ? type : { kind: "field", type, expr: make(good.map((o) => o.expr)), range };
}

export function fieldUnary(op: "-" | "!", a: Value, range: Range): Value | string {
  return operation([a], range, ([arg]) => ({ kind: "unary", op, arg, range: NOWHERE }), ([arg]) => ({ kind: "unary", op, arg }));
}

export function fieldBinary(op: string, a: Value, b: Value, range: Range): Value | string {
  if (op === "/" && (b.kind === "num" || b.kind === "vec") && (b.kind === "num" ? [b.value] : b.value).includes(0)) {
    return "This divides by zero";
  }
  return operation(
    [a, b],
    range,
    ([left, right]) => ({ kind: "binary", op, left, right, range: NOWHERE }),
    ([left, right]) => ({ kind: "binary", op, left, right })
  );
}

/** A call to one of the script built-ins. */
export function fieldCall(callee: string, args: readonly Value[], range: Range): Value | string {
  return operation(args, range, (a) => ({ kind: "call", callee, calleeRange: NOWHERE, args: a, range: NOWHERE }), (a) => ({ kind: "call", callee, args: a }));
}

export function fieldSwizzle(base: Value, comps: string, range: Range): Value | string {
  return operation([base], range, ([b]) => ({ kind: "swizzle", base: b, comps, range: NOWHERE }), ([b]) => ({ kind: "swizzle", base: b, comps }));
}

/** A shape's distance at a point. */
export function shapeAt(shape: WireValue, args: readonly Value[], range: Range): Value | string {
  const point = args.length === 1 ? operand(args[0]) : undefined;
  if (point === undefined || point.type.kind !== "num" || point.type.size !== 3) {
    return `A shape is called with one point, as in ${shape.name ?? "shape"}(p)`;
  }
  return { kind: "field", type: F32 as NumType, expr: { kind: "shape", shape, point: point.expr }, range };
}

function withoutLet(e: FieldExpr): FieldExpr {
  return e.kind === "let" ? withoutLet(e.value) : e;
}

/** The output of an Expression node for a field. Undefined when no socket holds a value of its type. */
export function wireOf(f: FieldValue): WireValue | undefined {
  if (f.wire === undefined && f.type.kind === "num" && (f.type.size === 1 || f.type.size === 3)) {
    const type = f.type.size === 1 ? "float" : "vec3";
    const fn: ExprFunction = { kind: "expr", name: "math", description: "", params: [], outputs: [{ key: "result", type, description: "" }], expr: withoutLet(f.expr) };
    f.wire = { kind: "wire", type, call: { fn, args: new Map(), range: f.range }, out: "result" };
  }
  return f.wire;
}

/** The shape whose distance is v, for field(). Undefined when v isn't a number. */
export function shapeFrom(v: Value, args: WireValue["call"]["args"], range: Range): WireValue | undefined {
  const o = operand(v);
  if (o === undefined || o.type.kind !== "num" || o.type.size !== 1) {
    return undefined;
  }
  const fn: ExprFunction = { kind: "expr", name: "field", description: "", params: [], outputs: [{ key: "result", type: "sdf", description: "" }], expr: withoutLet(o.expr) };
  return { kind: "wire", type: "sdf", call: { fn, args, range }, out: "result" };
}

/** Whether a value was worked out from a group's parameter. */
export function usesParam(v: Value): boolean {
  const seen = new Set<FieldExpr>();
  const walk = (e: FieldExpr): boolean => {
    if (seen.has(e)) {
      return false;
    }
    seen.add(e);
    switch (e.kind) {
      case "const":
        return false;
      case "wire":
        return usesParam(e.wire);
      case "let":
        return walk(e.value);
      case "unary":
        return walk(e.arg);
      case "binary":
        return walk(e.left) || walk(e.right);
      case "call":
        return e.args.some(walk);
      case "shape":
        return usesParam(e.shape) || walk(e.point);
      case "swizzle":
        return walk(e.base);
    }
  };
  if (v.kind === "wire") {
    const { fn } = v.call;
    return fn.kind === "params" || (fn.kind === "expr" && walk(fn.expr));
  }
  return v.kind === "param" || (v.kind === "field" && walk(v.expr));
}
