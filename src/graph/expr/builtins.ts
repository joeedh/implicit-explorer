import { BOOL, F32, vecType, typeLabel, type ExprType } from "./types.js";

/**
 * Built-in functions. Each entry checks argument types (returning the result type, or an
 * error message) and emits WGSL. User values never reach a WGSL built-in that can fail or
 * produce NaN on a bad argument: those go through the guarded forms or the xm_* helpers
 * in the prelude (see helperPrelude).
 */
export interface Builtin {
  check(args: ExprType[]): ExprType | string;
  emit(args: string[], argTypes: ExprType[], result: ExprType): string;
  /** Shown in errors, e.g. "clamp(x, lo, hi)". */
  signature: string;
}

function isNum(t: ExprType): t is { kind: "num"; size: 1 | 2 | 3 | 4 } {
  return t.kind === "num";
}

/** WGSL for the f32 constant c at vector size n. */
export function splatConst(c: string, n: number): string {
  return n === 1 ? c : `vec${n}f(${c})`;
}

/** WGSL converting expr from size `from` to size n; only a scalar ever needs widening. */
export function widen(expr: string, from: number, n: number): string {
  return from === 1 && n > 1 ? `vec${n}f(${expr})` : expr;
}

/**
 * The component-wise size of a generic call: every argument is a float or vector, and
 * vectors all share one size, which scalars splat to.
 */
function genericSize(args: ExprType[], count: number, name: string): number | string {
  if (args.length !== count) {
    return `${name} takes ${count} argument${count === 1 ? "" : "s"}, not ${args.length}`;
  }
  let n = 1;
  for (const a of args) {
    if (!isNum(a)) {
      return `${name} takes numbers, not ${typeLabel(a)}`;
    }
    if (a.size !== 1) {
      if (n !== 1 && n !== a.size) {
        return `${name} can't mix ${typeLabel(vecType("num", n))} and ${typeLabel(a)}`;
      }
      n = a.size;
    }
  }
  return n;
}

/** A component-wise function: arguments splat to a common size, the result has that size. */
function generic(name: string, count: number, signature: string, form?: (a: string[], n: number) => string): Builtin {
  return {
    signature,
    check(args) {
      const n = genericSize(args, count, name);
      return typeof n === "string" ? n : vecType("num", n);
    },
    emit(args, argTypes, result) {
      const n = (result as { size: number }).size;
      const wide = args.map((a, i) => widen(a, (argTypes[i] as { size: number }).size, n));
      return form !== undefined ? form(wide, n) : `${name}(${wide.join(", ")})`;
    },
  };
}

/** A function from one vector (or float) to a float, e.g. length. */
function reduce(name: string, count: number, signature: string, minSize = 1): Builtin {
  return {
    signature,
    check(args) {
      const n = genericSize(args, count, name);
      if (typeof n === "string") {
        return n;
      }
      if (n < minSize || args.some((a) => (a as { size: number }).size !== n)) {
        return `${name} takes ${minSize > 1 ? "vectors" : "values"} of one size`;
      }
      return F32;
    },
    emit(args) {
      return `${name}(${args.join(", ")})`;
    },
  };
}

function constructor(size: 2 | 3 | 4): Builtin {
  return {
    signature: `vec${size}(...)`,
    check(args) {
      if (args.length === 1 && isNum(args[0]) && args[0].size === 1) {
        return vecType("num", size);
      }
      let total = 0;
      for (const a of args) {
        if (!isNum(a)) {
          return `vec${size} takes numbers, not ${typeLabel(a)}`;
        }
        total += a.size;
      }
      return total === size
        ? vecType("num", size)
        : `vec${size} needs ${size} components (or one float), but got ${total}`;
    },
    emit(args) {
      return `vec${size}f(${args.join(", ")})`;
    },
  };
}

const boolReduce = (name: string): Builtin => ({
  signature: `${name}(b)`,
  check(args) {
    if (args.length !== 1 || args[0].kind !== "bool") {
      return `${name} takes one bool or bool vector`;
    }
    return BOOL;
  },
  emit(args) {
    return `${name}(${args[0]})`;
  },
});

export const BUILTINS: Record<string, Builtin> = {
  sin: generic("sin", 1, "sin(x)"),
  cos: generic("cos", 1, "cos(x)"),
  tan: generic("tan", 1, "tan(x)"),
  atan: generic("atan", 1, "atan(x)"),
  abs: generic("abs", 1, "abs(x)"),
  sign: generic("sign", 1, "sign(x)"),
  floor: generic("floor", 1, "floor(x)"),
  ceil: generic("ceil", 1, "ceil(x)"),
  fract: generic("fract", 1, "fract(x)"),
  exp: generic("exp", 1, "exp(x)"),
  radians: generic("radians", 1, "radians(x)"),
  degrees: generic("degrees", 1, "degrees(x)"),
  asin: generic("asin", 1, "asin(x)", ([a], n) => `asin(clamp(${a}, ${splatConst("-1.0", n)}, ${splatConst("1.0", n)}))`),
  acos: generic("acos", 1, "acos(x)", ([a], n) => `acos(clamp(${a}, ${splatConst("-1.0", n)}, ${splatConst("1.0", n)}))`),
  sqrt: generic("sqrt", 1, "sqrt(x)", ([a], n) => `sqrt(max(${a}, ${splatConst("0.0", n)}))`),
  log: generic("log", 1, "log(x)", ([a], n) => `log(max(${a}, ${splatConst("1e-30", n)}))`),
  atan2: generic("atan2", 2, "atan2(y, x)"),
  min: generic("min", 2, "min(a, b)"),
  max: generic("max", 2, "max(a, b)"),
  step: generic("step", 2, "step(edge, x)"),
  pow: generic("pow", 2, "pow(x, y)", ([a, b]) => `pow(abs(${a}), ${b})`),
  mod: generic("mod", 2, "mod(x, y)", ([a, b], n) => `xm_mod${n}(${a}, ${b})`),
  clamp: generic("clamp", 3, "clamp(x, lo, hi)"),
  mix: generic("mix", 3, "mix(a, b, t)"),
  smoothstep: generic("smoothstep", 3, "smoothstep(e0, e1, x)", ([a, b, c], n) => `xm_smoothstep${n}(${a}, ${b}, ${c})`),
  length: reduce("length", 1, "length(v)"),
  distance: reduce("distance", 2, "distance(a, b)"),
  dot: reduce("dot", 2, "dot(a, b)", 2),
  normalize: {
    signature: "normalize(v)",
    check(args) {
      const a = args[0];
      if (args.length !== 1 || !isNum(a) || a.size === 1) {
        return "normalize takes one vector";
      }
      return a;
    },
    emit(args, argTypes) {
      return `xm_normalize${(argTypes[0] as { size: number }).size}(${args[0]})`;
    },
  },
  cross: {
    signature: "cross(a, b)",
    check(args) {
      if (args.length !== 2 || args.some((a) => !isNum(a) || a.size !== 3)) {
        return "cross takes two vec3s";
      }
      return vecType("num", 3);
    },
    emit(args) {
      return `cross(${args[0]}, ${args[1]})`;
    },
  },
  select: {
    signature: "select(ifFalse, ifTrue, cond)",
    check(args) {
      if (args.length !== 3) {
        return "select takes 3 arguments: select(ifFalse, ifTrue, cond)";
      }
      const n = genericSize(args.slice(0, 2), 2, "select");
      if (typeof n === "string") {
        return n;
      }
      const cond = args[2];
      if (cond.kind !== "bool" || (cond.size !== 1 && cond.size !== n)) {
        return `select's condition must be a bool${n > 1 ? ` or bvec${n}` : ""}`;
      }
      return vecType("num", n);
    },
    emit(args, argTypes, result) {
      const n = (result as { size: number }).size;
      const f = widen(args[0], (argTypes[0] as { size: number }).size, n);
      const t = widen(args[1], (argTypes[1] as { size: number }).size, n);
      return `select(${f}, ${t}, ${args[2]})`;
    },
  },
  any: boolReduce("any"),
  all: boolReduce("all"),
  vec2: constructor(2),
  vec3: constructor(3),
  vec4: constructor(4),
};

function vt(n: number): string {
  return n === 1 ? "f32" : `vec${n}f`;
}

/** WGSL helpers the emitted expressions call. Included once in every compiled module. */
export function helperPrelude(): string {
  const out: string[] = ["fn xm_rt(x: f32) -> f32 { return x; }"];

  for (let n = 1; n <= 4; n++) {
    const t = vt(n);
    const zero = splatConst("0.0", n);
    const one = splatConst("1.0", n);

    // floored modulo; a zero divisor gives 0 rather than NaN
    out.push(
      `fn xm_mod${n}(a: ${t}, b: ${t}) -> ${t} { return select(a - b * floor(a / b), ${zero}, b == ${zero}); }`
    );
    // smoothstep with equal edges degrades to a step instead of dividing by zero
    out.push(
      `fn xm_smoothstep${n}(e0: ${t}, e1: ${t}, x: ${t}) -> ${t} {`,
      `  let d = e1 - e0;`,
      `  let t = clamp((x - e0) / select(d, ${one}, d == ${zero}), ${zero}, ${one});`,
      `  return select(t * t * (3.0 - 2.0 * t), step(e0, x), d == ${zero});`,
      `}`
    );
    if (n > 1) {
      out.push(`fn xm_normalize${n}(v: ${t}) -> ${t} { return v * inverseSqrt(max(dot(v, v), 1e-30)); }`);
    }
  }
  return out.join("\n");
}
