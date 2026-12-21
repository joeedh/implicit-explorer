import { convertFor, type Bound, type Report } from "./bind.js";
import { rand } from "./constants.js";
import { fieldCall, isField, shapeFrom, usesParam } from "./fields.js";
import type { Range } from "./messages.js";
import { functionOf } from "./names.js";
import { describe, ERROR, num, resultOf, type NodeCall, type Value, type WireValue } from "./values.js";

/*
 * Functions that aren't one node or one piece of arithmetic. They get their arguments evaluated,
 * with loops unrolled.
 */

export interface SpecialFunction {
  usage: string;
  description: string;
  run(args: readonly Bound[], range: Range, report: Report): Value;
}

/** A call to a node with shapes and plain values that are known to fit. */
function shapeCall(typeName: string, args: NodeCall["args"], range: Range): WireValue {
  return resultOf({ fn: functionOf(typeName), args, range }) as WireValue;
}

export function combine(typeName: string, a: WireValue, b: WireValue, range: Range): WireValue {
  return shapeCall(typeName, new Map([["a", a], ["b", b]]), range);
}

/** Joins shapes in evenly split pairs, which keeps the graph shallow. */
function pairUp(shapes: readonly WireValue[], range: Range): WireValue {
  if (shapes.length === 1) {
    return shapes[0];
  }
  const half = Math.ceil(shapes.length / 2);
  return combine("ImpUnion", pairUp(shapes.slice(0, half), range), pairUp(shapes.slice(half), range), range);
}

/** The arguments that are shapes, or undefined when any argument is something else. */
function shapes(name: string, args: readonly Bound[], report: Report): WireValue[] | undefined {
  const out: WireValue[] = [];
  let ok = true;
  for (const a of args) {
    if (a.value.kind === "wire" && a.value.type === "sdf") {
      out.push(a.value);
    } else {
      ok = false;
      if (a.value.kind !== "error") {
        report(`${name} takes shapes, not ${describe(a.value)}`, a.range);
      }
    }
  }
  return ok ? out : undefined;
}

function noNames(name: string, args: readonly Bound[], report: Report): boolean {
  const named = args.find((a) => a.name !== undefined);
  if (named !== undefined) {
    report(`${name}'s arguments have no names`, named.whole);
  }
  return named === undefined;
}

function numbers(name: string, usage: string, args: readonly Bound[], min: number, max: number, range: Range, report: Report): number[] | undefined {
  if (!noNames(name, args, report) || args.some((a) => a.value.kind === "error")) {
    return undefined;
  }
  const inside = args.find((a) => usesParam(a.value));
  if (inside !== undefined) {
    report(`${name} needs numbers known while compiling, and a group is compiled once for all its calls. Use fn instead of group`, inside.range);
    return undefined;
  }
  const out = args.map((a) => (a.value.kind === "num" ? a.value.value : Number.NaN));
  if (out.length < min || out.length > max || out.some(Number.isNaN)) {
    report(`${name} is called as ${usage}, with numbers`, range);
    return undefined;
  }
  return out;
}

/** The most steps one range may have. */
const MAX_RANGE = 10000;

/** at's short forms: a Transform with only one of its settings. */
function transform(key: "rotate" | "scale"): SpecialFunction["run"] {
  return (args, range, report) => {
    const [shape, by, extra] = args;
    if (args.some((a) => a.value.kind === "error")) {
      return ERROR;
    }
    if (shape?.value.kind !== "wire" || shape.value.type !== "sdf" || by === undefined || extra !== undefined || (by.name !== undefined && by.name !== key)) {
      report(`${key} is called as shape.${key}(${key === "rotate" ? "[0, 45, 0]" : "2"})`, range);
      return ERROR;
    }
    const v = by.value;
    if (key === "rotate" && v.kind === "num") {
      report("rotate takes a vector of degrees about X, Y and Z, not a number", by.range);
      return ERROR;
    }
    const held = convertFor("ImpTransform", key, "at", by, report);
    return held === undefined ? ERROR : shapeCall("ImpTransform", new Map([["shape", shape.value], [key, held]]), range);
  };
}

export const SPECIAL_FUNCTIONS: ReadonlyMap<string, SpecialFunction> = new Map(
  Object.entries({
    union: {
      usage: "union(a, b, ...)",
      description: "Combines any number of shapes into one. A loop can be an argument: union(for i in range(5): post.at([i, 0, 0]))",
      run(args, range, report) {
        const list = noNames("union", args, report) ? shapes("union", args, report) : undefined;
        if (list?.length === 0) {
          report("union needs at least one shape", range);
        }
        return list !== undefined && list.length > 0 ? pairUp(list, range) : ERROR;
      },
    },
    join: {
      usage: "join(a, b, ..., blend = 0.25)",
      description: "Combines shapes one after another, blending them together where they meet. Blend is the size of the rounded region",
      run(args, range, report) {
        const last = args.at(-1);
        const byName = args.find((a) => a.name === "blend");
        const blend = byName ?? (last !== undefined && (last.value.kind === "num" || isField(last.value)) ? last : undefined);
        const rest = args.filter((a) => a !== blend);
        const list = noNames("join", rest, report) ? shapes("join", rest, report) : undefined;
        const held = blend !== undefined ? convertFor("ImpSmoothUnion", "blend", "join", blend, report) : undefined;
        if (blend !== undefined && held === undefined) {
          return ERROR;
        }
        if (list === undefined || list.length < 2) {
          if (list !== undefined) {
            report("join needs at least two shapes", range);
          }
          return ERROR;
        }
        return list.reduce((a, b) => {
          const pair: NodeCall["args"] = new Map([["a", a], ["b", b]]);
          return shapeCall("ImpSmoothUnion", held === undefined ? pair : pair.set("blend", held), range);
        });
      },
    },
    field: {
      usage: "field(lipschitz = 1) { distance }",
      description:
        "A shape from a distance function written by hand: the distance from p to the surface, negative inside. Lipschitz is the most the " +
        "result can change per unit of distance; raise it if the shape has holes. Another shape's distance at a point is shape(point)",
      run(args, range, report) {
        const [body, by, extra] = args;
        if (args.some((a) => a.value.kind === "error")) {
          return ERROR;
        }
        if (body === undefined || body.name !== undefined || extra !== undefined || (by?.name !== undefined && by.name !== "lipschitz")) {
          report("field is called as field(lipschitz: 1.5) { distance }", range);
          return ERROR;
        }
        const held = by !== undefined ? convertFor("ImpExpr", "lipschitz", "field", by, report) : undefined;
        const shape = shapeFrom(body.value, held !== undefined ? new Map([["lipschitz", held]]) : new Map(), range);
        if (shape === undefined) {
          report(`field's distance is a number, not ${describe(body.value)}`, body.range);
        }
        return shape === undefined || (by !== undefined && held === undefined) ? ERROR : shape;
      },
    },
    rotate: {
      usage: "rotate(shape, [x, y, z])",
      description: "Turns a shape by degrees about X, then Y, then Z",
      run: transform("rotate"),
    },
    scale: {
      usage: "scale(shape, factor)",
      description: "Scales a shape by a number, or by a vector with a factor for each axis",
      run: transform("scale"),
    },
    range: {
      usage: "range(count) or range(from, to, step = 1)",
      description: "Numbers to loop over: 0 up to count - 1, or from up to but not including to",
      run(args, range, report) {
        const v = numbers("range", "range(count) or range(from, to, step)", args, 1, 3, range, report);
        if (v === undefined) {
          return ERROR;
        }
        const [from, to, step = 1] = v.length === 1 ? [0, v[0]] : v;
        // a little less than the exact count, so that range(0, 1, 0.1) stops before 1
        const count = Math.ceil((to - from) / step - 1e-9);
        if (step === 0 || count > MAX_RANGE) {
          report(step === 0 ? "range's step can't be 0" : `This range has ${count} steps; the most is ${MAX_RANGE}`, range);
          return ERROR;
        }
        return { kind: "list", items: Array.from({ length: Math.max(0, count) }, (_, i) => num(from + i * step)) };
      },
    },
    rand: {
      usage: "rand(seed) or rand(seed, low, high)",
      description: "A random number that's always the same for the same seed, from 0 to 1 or from low to high",
      run(args, range, report) {
        const v = numbers("rand", "rand(seed) or rand(seed, low, high)", args, 1, 3, range, report);
        if (v === undefined) {
          return ERROR;
        }
        if (v.length === 2) {
          report("rand is called as rand(seed) or rand(seed, low, high)", range);
          return ERROR;
        }
        const [seed, low = 0, high = 1] = v;
        return num(low + (high - low) * rand(seed));
      },
    },
    select: {
      usage: "select(ifFalse, ifTrue, condition)",
      description:
        "One of two values, by a condition. Between numbers or vectors the condition can change over space; otherwise it has to be known " +
        "while compiling. The order is the same as in Expression scripts",
      run(args, range, report) {
        const [no, yes, cond] = args;
        if (args.length === 3 && cond.value.kind === "field" && args.every((a) => a.name === undefined && a.value.kind !== "error")) {
          const r = fieldCall("select", args.map((a) => a.value), range);
          return typeof r === "string" ? (report(r, range), ERROR) : r;
        }
        if (args.length !== 3 || !noNames("select", args, report) || (cond.value.kind !== "bool" && cond.value.kind !== "error")) {
          report("select is called as select(ifFalse, ifTrue, condition)", range);
          return ERROR;
        }
        return cond.value.kind === "bool" ? (cond.value.value ? yes.value : no.value) : ERROR;
      },
    },
  } satisfies Record<string, SpecialFunction>)
);
