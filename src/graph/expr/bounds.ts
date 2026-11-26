import { exactArith, exactLow, productSlope, ulp, UNKNOWN, type Bound } from "../codegen/bounds.js";
import type { Expr, Program } from "./parser.js";
import type { ExprType } from "./types.js";

/*
 * Slope and magnitude bounds of an expression (plan 0009, Phase 2b), on the CPU, over a checked
 * program. Vectors use the Euclidean norm. A component-wise function whose derivative is at most
 * c in size has slope c·L on a vector too, since each component moves by at most c times its
 * argument's. Products use the max norm of one side, which is at most its M.
 */

type Thunk = () => number;
type Maybe = Thunk | undefined;

const f32 = Math.fround;
const ZERO: Thunk = () => 0;
const HALF_PI = Math.PI / 2;

function size(t: ExprType | undefined): number {
  return t !== undefined && t.kind !== "sdf" ? t.size : 1;
}

/** A bound from its parts; a steady one has slope 0 whatever L says. */
function make(varies: boolean, L: Maybe, M: Maybe, known?: Pick<Bound, "exact" | "err">): Bound {
  return varies ? { varies, L, M } : { varies, L: ZERO, M, ...known };
}

/** All of ts, combined by fn; undefined when any is unknown. */
function all(ts: readonly Maybe[], fn: (xs: number[]) => number): Maybe {
  return ts.every((t) => t !== undefined) ? () => fn(ts.map((t) => t!())) : undefined;
}

const sum = (...ts: Maybe[]) => all(ts, (xs) => xs.reduce((a, b) => a + b, 0));
const hypot = (...ts: Maybe[]) => all(ts, (xs) => Math.hypot(...xs));
const most = (...ts: Maybe[]) => all(ts, (xs) => Math.max(...xs));
const times = (c: number, t: Maybe): Maybe => t && (() => c * t());
const prod = (a: Maybe, b: Maybe) => all([a, b], ([x, y]) => x * y);
/** a over the least |b| can be; an infinite bound when b may be zero. */
const ratio = (a: Maybe, b: Bound): Maybe => {
  const low = exactLow(b);
  return a && low && (() => a() / low());
};
const constant = (c: number): Thunk => () => c;

/** A scalar splatted to n components: √n times as large and as steep. */
function widen(b: Bound, from: number, n: number): Bound {
  if (from !== 1 || n === 1) {
    return b;
  }
  const r = Math.sqrt(n);
  return make(b.varies, times(r, b.L), times(r, b.M));
}

/** The larger of two values (min, max, clamp, select): the larger bound for scalars, else the norm of both. */
function either(n: number, ...ts: Maybe[]): Maybe {
  return n === 1 ? most(...ts) : hypot(...ts);
}

export interface BoundOptions {
  /** The bound of each variable: the point, and the node's inputs. Shape inputs are absent. */
  vars: ReadonlyMap<string, Bound>;
}

class ExprBounds {
  private readonly names = new Map<string, Bound>();

  constructor(private readonly opts: BoundOptions) {
    for (const [k, v] of opts.vars) {
      this.names.set(k, v);
    }
  }

  program(p: Program): Bound {
    for (const stmt of p.lets) {
      this.names.set(stmt.name, this.expr(stmt.value));
    }
    return this.expr(p.result!);
  }

  private expr(e: Expr): Bound {
    switch (e.kind) {
      case "num": {
        const v = f32(e.value);
        return make(false, ZERO, constant(Math.abs(v)), { exact: constant(v) });
      }
      case "bool":
        return { varies: false };
      case "var":
        return this.names.get(e.name) ?? UNKNOWN;
      case "unary": {
        const a = this.expr(e.arg);
        const ex = a.exact;
        return e.op === "-" ? make(a.varies, a.L, a.M, { exact: ex && (() => -ex()), err: a.err }) : { varies: a.varies };
      }
      case "binary":
        return this.binary(e);
      case "swizzle": {
        const b = this.expr(e.base);
        // a component used k times counts √k times in the norm
        const counts = [...e.comps].reduce((m, c) => m.set(c, (m.get(c) ?? 0) + 1), new Map<string, number>());
        const r = Math.sqrt(Math.max(...counts.values()));
        return make(b.varies, times(r, b.L), times(r, b.M));
      }
      case "call":
        return this.call(e);
    }
  }

  private binary(e: Extract<Expr, { kind: "binary" }>): Bound {
    const a = this.expr(e.left);
    const b = this.expr(e.right);
    const varies = a.varies || b.varies;
    if (e.left.type?.kind !== "num" || !"+-*/%".includes(e.op)) {
      return { varies };
    }
    const na = size(e.left.type);
    const nb = size(e.right.type);
    const n = Math.max(na, nb);
    switch (e.op) {
      case "+":
      case "-": {
        const [wa, wb] = [widen(a, na, n), widen(b, nb, n)];
        return make(varies, sum(wa.L, wb.L), sum(wa.M, wb.M), exactArith(e.op, a, b));
      }
      case "*":
        return make(varies, productSlope(a, b), prod(a.M, b.M), exactArith("*", a, b));
      case "/":
        // WGSL's divide isn't correctly rounded, so the result isn't exact
        if (!b.varies && b.exact !== undefined) {
          return make(varies, ratio(a.L, b), ratio(a.M, b));
        }
        return make(varies, undefined, undefined);
      case "%":
        return make(varies, undefined, modMagnitude(widen(a, na, n), widen(b, nb, n)));
    }
    return UNKNOWN;
  }

  private call(e: Extract<Expr, { kind: "call" }>): Bound {
    const args = e.args.map((a) => this.expr(a));
    const varies = args.some((a) => a.varies);
    if (e.type?.kind !== "num") {
      return { varies };
    }
    if (this.opts.vars.has(e.callee) || !(e.callee in RULES)) {
      // a shape evaluated at a point: its value, but no bound on it
      return make(varies, undefined, undefined);
    }
    const n = size(e.type);
    const types = e.args.map((a) => size(a.type));
    const wide = args.map((a, i) => widen(a, types[i], n));
    return RULES[e.callee]({ args, wide, types, n, varies });
  }
}

interface CallArgs {
  /** The arguments' bounds as written. */
  args: Bound[];
  /** Widened to the result's size, for component-wise functions. */
  wide: Bound[];
  /** The arguments' sizes. */
  types: number[];
  n: number;
  varies: boolean;
}

type Rule = (c: CallArgs) => Bound;

/** A component-wise function with derivative at most c in size, and each component at most cap. */
function lipschitz(c: number | ((a: Bound) => Maybe), cap?: (a: Bound, n: number) => Maybe): Rule {
  return ({ wide: [a], n, varies }) => {
    const k = typeof c === "number" ? constant(c) : c(a);
    return make(varies, prod(k, a.L), cap?.(a, n));
  };
}

/** A function that jumps (floor, sign), so its slope is unknown, with each component at most cap. */
function jumps(cap: (a: Bound, n: number) => Maybe): Rule {
  return ({ wide: [a], n, varies }) => make(varies, undefined, cap(a, n));
}

const capped = (c: number) => (_a: Bound, n: number) => constant(Math.sqrt(n) * c);
// |sin x| ≤ |x| and |atan x| ≤ |x|, so the smaller of the two caps
const atMost = (c: number) => (a: Bound, n: number) => {
  const M = a.M;
  const cap = Math.sqrt(n) * c;
  return M === undefined ? constant(cap) : () => Math.min(M(), cap);
};
const unknown: Rule = ({ varies }) => make(varies, undefined, undefined);

/**
 * A - B*floor(A/B) lies between 0 and B in exact arithmetic, but f32 rounds the floor once A/B
 * passes 2^24, so it's bounded by 2*M_A + M_B instead.
 */
const modMagnitude = (a: Bound, b: Bound): Maybe => all([a.M, b.M], ([x, y]) => 2 * x + y);

/** asin and acos have slope 1/√(1 − x²), finite while |x| ≤ M < 1. */
const arcSlope = (a: Bound): Maybe => a.M && (() => (a.M!() < 1 ? 1 / Math.sqrt(1 - a.M!() ** 2) : Infinity));

const RULES: Record<string, Rule> = {
  sin: lipschitz(1, atMost(1)),
  cos: lipschitz(1, capped(1)),
  tan: unknown,
  atan: lipschitz(1, atMost(HALF_PI)),
  abs: lipschitz(1, (a) => a.M),
  sign: jumps(capped(1)),
  floor: jumps((a, n) => sum(a.M, constant(Math.sqrt(n)))),
  ceil: jumps((a, n) => sum(a.M, constant(Math.sqrt(n)))),
  fract: jumps(capped(1)),
  // e^x has slope e^M while every component is at most M
  exp: lipschitz((a) => a.M && (() => Math.exp(a.M!())), (a, n) => a.M && (() => Math.sqrt(n) * Math.exp(a.M!()))),
  radians: lipschitz(Math.PI / 180, (a) => times(Math.PI / 180, a.M)),
  degrees: lipschitz(180 / Math.PI, (a) => times(180 / Math.PI, a.M)),
  asin: lipschitz(arcSlope, capped(HALF_PI)),
  acos: lipschitz(arcSlope, capped(Math.PI)),
  sqrt: jumps((a, n) => a.M && (() => Math.sqrt(n * a.M!()))),
  log: unknown,
  atan2: ({ n, varies }) => make(varies, undefined, constant(Math.sqrt(n) * Math.PI)),
  min: ({ wide: [a, b], n, varies }) => make(varies, either(n, a.L, b.L), either(n, a.M, b.M)),
  max: ({ wide: [a, b], n, varies }) => make(varies, either(n, a.L, b.L), either(n, a.M, b.M)),
  step: jumps(capped(1)),
  pow: unknown,
  mod: ({ wide: [a, b], varies }) => make(varies, undefined, modMagnitude(a, b)),
  clamp: ({ wide: [x, lo, hi], n, varies }) => make(varies, either(n, x.L, lo.L, hi.L), either(n, lo.M, hi.M)),
  // a·(1 − t) + b·t, with t's own bounds: its max norm is at most M_t either way
  mix: ({ wide: [a, b], args: [, , t], varies }) => {
    const te = t.exact;
    const oneMinusT = te !== undefined ? () => Math.abs(f32(1 - te())) + (t.err?.() ?? 0) + ulp(1 + Math.abs(te())) : sum(constant(1), t.M);
    const L = [prod(a.L, oneMinusT), prod(b.L, t.M)];
    if (t.varies) {
      L.push(prod(sum(a.M, b.M), t.L));
    }
    return make(varies, sum(...L), sum(prod(a.M, oneMinusT), prod(b.M, t.M)));
  },
  // constant edges e0 ≠ e1: slope at most 1.5 / |e1 − e0|, the WGSL's f32 difference
  smoothstep: ({ args: [e0, e1], wide: [, , x], n, varies }) => {
    const gap = !e0.varies && !e1.varies ? exactLow({ varies: false, ...exactArith("-", e1, e0) }) : undefined;
    const slope = gap && (() => 1.5 / gap());
    return make(varies, prod(slope, x.L), constant(Math.sqrt(n)));
  },
  length: ({ args: [v], varies }) => make(varies, v.L, v.M),
  distance: ({ args: [a, b], varies }) => make(varies, sum(a.L, b.L), sum(a.M, b.M)),
  dot: ({ args: [a, b], varies }) => make(varies, productSlope(a, b), prod(a.M, b.M)),
  normalize: ({ varies }) => make(varies, undefined, constant(1)),
  cross: ({ args: [a, b], varies }) => make(varies, productSlope(a, b), prod(a.M, b.M)),
  // a changing condition jumps between the two; a steady one picks either, or each component
  select: ({ wide: [a, b], args: [, , cond], types, n, varies }) => {
    const L = cond.varies ? undefined : either(types[2], a.L, b.L);
    return make(varies, L, either(n, a.M, b.M));
  },
  vec2: construct,
  vec3: construct,
  vec4: construct,
};

/** vecN(...): a scalar splats; otherwise the parts' norms combine. */
function construct({ args, wide, types, varies }: CallArgs): Bound {
  if (args.length === 1 && types[0] === 1) {
    return wide[0];
  }
  return make(varies, hypot(...args.map((a) => a.L)), hypot(...args.map((a) => a.M)));
}

/** The bound of a checked program's result. */
export function programBound(program: Program, opts: BoundOptions): Bound {
  return new ExprBounds(opts).program(program);
}
