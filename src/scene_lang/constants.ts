import { describe, num, vec, type Value, type Vec } from "./values.js";

/*
 * Math on values known while compiling. The functions share their names and their rules with
 * Expression scripts (src/graph/expr/builtins.ts): % is floored, pow takes |x|, and angles are in
 * radians. An error is returned as its text.
 */

const mod = (a: number, b: number) => a - b * Math.floor(a / b);
const clamp = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi);

const ARITHMETIC: Record<string, (a: number, b: number) => number> = {
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "/": (a, b) => a / b,
  "%": mod,
};

const COMPARE: Record<string, (a: number, b: number) => boolean> = {
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
};

const COMPONENTWISE: Record<string, { args: string[]; run: (...v: number[]) => number }> = {
  sin: { args: ["x"], run: Math.sin },
  cos: { args: ["x"], run: Math.cos },
  tan: { args: ["x"], run: Math.tan },
  asin: { args: ["x"], run: (x) => Math.asin(clamp(x, -1, 1)) },
  acos: { args: ["x"], run: (x) => Math.acos(clamp(x, -1, 1)) },
  atan: { args: ["x"], run: Math.atan },
  atan2: { args: ["y", "x"], run: Math.atan2 },
  abs: { args: ["x"], run: Math.abs },
  sign: { args: ["x"], run: Math.sign },
  floor: { args: ["x"], run: Math.floor },
  ceil: { args: ["x"], run: Math.ceil },
  fract: { args: ["x"], run: (x) => x - Math.floor(x) },
  exp: { args: ["x"], run: Math.exp },
  log: { args: ["x"], run: (x) => Math.log(Math.max(x, 1e-30)) },
  sqrt: { args: ["x"], run: (x) => Math.sqrt(Math.max(x, 0)) },
  radians: { args: ["x"], run: (x) => (x * Math.PI) / 180 },
  degrees: { args: ["x"], run: (x) => (x * 180) / Math.PI },
  min: { args: ["a", "b"], run: Math.min },
  max: { args: ["a", "b"], run: Math.max },
  mod: { args: ["x", "y"], run: mod },
  pow: { args: ["x", "y"], run: (x, y) => Math.pow(Math.abs(x), y) },
  step: { args: ["edge", "x"], run: (edge, x) => (x >= edge ? 1 : 0) },
  clamp: { args: ["x", "lo", "hi"], run: clamp },
  mix: { args: ["a", "b", "t"], run: (a, b, t) => a * (1 - t) + b * t },
  smoothstep: {
    args: ["e0", "e1", "x"],
    run: (e0, e1, x) => {
      const t = e0 === e1 ? Number(x >= e0) : clamp((x - e0) / (e1 - e0), 0, 1);
      return t * t * (3 - 2 * t);
    },
  },
};

const dot = (a: Vec, b: Vec) => a.reduce((sum, x, i) => sum + x * b[i], 0);

const VECTOR: Record<string, { args: string[]; run: (...v: Vec[]) => number | Vec }> = {
  length: { args: ["v"], run: (v) => Math.hypot(...v) },
  distance: { args: ["a", "b"], run: (a, b) => Math.hypot(...a.map((x, i) => x - b[i])) },
  dot: { args: ["a", "b"], run: dot },
  cross: { args: ["a", "b"], run: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] },
  normalize: {
    args: ["v"],
    run: (v) => {
      const l = Math.hypot(...v);
      return v.map((x) => (l > 0 ? x / l : 0));
    },
  },
};

export const CONSTANT_FUNCTIONS: ReadonlyMap<string, string[]> = new Map(
  [...Object.entries(COMPONENTWISE), ...Object.entries(VECTOR)].map(([name, f]) => [name, f.args])
);

function finite(v: Value): Value | string {
  const ok = v.kind === "num" ? Number.isFinite(v.value) : v.kind !== "vec" || v.value.every(Number.isFinite);
  return ok ? v : "The result isn't a finite number";
}

/** Runs f on numbers, or on each component when any argument is a vector. */
function componentwise(args: readonly Value[], f: (...v: number[]) => number): Value | string {
  if (args.every((a) => a.kind === "num")) {
    return finite(num(f(...args.map((a) => a.value))));
  }
  const vectors = args.filter((a) => a.kind === "vec");
  const other = vectors.find((a) => a.value.length !== vectors[0].value.length);
  if (other !== undefined) {
    return `Can't combine ${describe(vectors[0])} and ${describe(other)}`;
  }
  const at = (i: number) => f(...args.map((a) => (a.kind === "vec" ? a.value[i] : (a as { value: number }).value)));
  return finite(vec(vectors[0].value.map((_, i) => at(i))));
}

const isNumeric = (v: Value) => v.kind === "num" || v.kind === "vec";

export function constantBinary(op: string, a: Value, b: Value): Value | string {
  if (op === "&&" || op === "||") {
    if (a.kind !== "bool" || b.kind !== "bool") {
      return `"${op}" combines true and false values, not ${describe(a)} and ${describe(b)}`;
    }
    return { kind: "bool", value: op === "&&" ? a.value && b.value : a.value || b.value };
  }
  if (op === "==" || op === "!=") {
    if (a.kind !== b.kind || (a.kind !== "num" && a.kind !== "bool" && a.kind !== "str")) {
      return `"${op}" can't compare ${describe(a)} and ${describe(b)}`;
    }
    return { kind: "bool", value: (a.value === (b as typeof a).value) === (op === "==") };
  }
  if (COMPARE[op] !== undefined) {
    if (a.kind !== "num" || b.kind !== "num") {
      return `"${op}" compares two numbers, not ${describe(a)} and ${describe(b)}`;
    }
    return { kind: "bool", value: COMPARE[op](a.value, b.value) };
  }
  const run = ARITHMETIC[op];
  if (run === undefined || !isNumeric(a) || !isNumeric(b)) {
    return `"${op}" can't combine ${describe(a)} and ${describe(b)}`;
  }
  if ((op === "/" || op === "%") && (b.kind === "num" ? b.value === 0 : (b.value as Vec).includes(0))) {
    return "This divides by zero";
  }
  return componentwise([a, b], run);
}

export function constantUnary(op: "-" | "!", a: Value): Value | string {
  if (op === "!") {
    return a.kind === "bool" ? { kind: "bool", value: !a.value } : `"!" needs true or false, not ${describe(a)}`;
  }
  return isNumeric(a) ? componentwise([a], (x) => -x) : `Can't negate ${describe(a)}`;
}

export function constantCall(name: string, args: readonly Value[]): Value | string {
  const names = CONSTANT_FUNCTIONS.get(name)!;
  if (args.length !== names.length) {
    return `${name} takes ${names.length} argument${names.length > 1 ? "s" : ""}: ${name}(${names.join(", ")})`;
  }
  const f = COMPONENTWISE[name];
  if (f !== undefined) {
    const bad = args.find((a) => !isNumeric(a));
    return bad !== undefined ? `${name} takes numbers and vectors, not ${describe(bad)}` : componentwise(args, f.run);
  }
  const bad = args.find((a) => a.kind !== "vec");
  if (bad !== undefined) {
    return `${name} takes vectors, not ${describe(bad)}`;
  }
  const vectors = args.map((a) => (a as { value: Vec }).value);
  if (vectors.some((v) => v.length !== vectors[0].length) || (name === "cross" && vectors[0].length !== 3)) {
    return name === "cross" ? "cross takes vectors of three numbers" : `${name} takes vectors of one size`;
  }
  const r = VECTOR[name].run(...vectors);
  return finite(typeof r === "number" ? num(r) : vec(r));
}

/** vec2, vec3 and vec4: a vector from numbers and smaller vectors, or from one number. */
export function constantVector(size: number, args: readonly Value[]): Value | string {
  const parts = args.flatMap((a) => (a.kind === "num" ? [a.value] : a.kind === "vec" ? a.value : [Number.NaN]));
  if (args.length === 1 && args[0].kind === "num") {
    return vec(Array.from({ length: size }, () => parts[0]));
  }
  if (parts.some(Number.isNaN)) {
    return `vec${size} takes numbers and vectors, not ${describe(args.find((a) => !isNumeric(a))!)}`;
  }
  return parts.length === size ? vec(parts) : `vec${size} needs ${size} numbers, not ${parts.length}`;
}

/** A fixed random number from 0 up to 1 for a seed. Nearby seeds give unrelated numbers. */
export function rand(seed: number): number {
  const bits = new Uint32Array(new Float64Array([seed]).buffer);
  let h = Math.imul(bits[0] ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(bits[1] ^ 0x7f4a7c15, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 2 ** 32;
}

/** An sRGB color as #rrggbb, in the linear values the renderer uses. */
export function hexColor(hex: string): Vec {
  const channel = (i: number) => {
    const s = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return [channel(1), channel(3), channel(5)];
}
