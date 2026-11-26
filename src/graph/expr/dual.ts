import type { DualWgsl } from "../codegen/dual_prelude.js";
import { BUILTINS, widen } from "./builtins.js";
import { wgslFloat, type EmitOptions } from "./emit.js";
import type { Expr, Program } from "./parser.js";
import type { ExprType } from "./types.js";

/*
 * Dual mode of the expression emitter (plan 0008): every number-typed expression becomes a
 * dual (Dn, see codegen/dual_prelude.ts), and bool-typed ones stay plain, comparing the
 * values. Each built-in maps to the dual helper that differentiates exactly the WGSL the
 * plain emitter writes for it.
 */

/** Built-ins whose dual helper has the same name and is elementwise. */
const ELEMENTWISE = new Set([
  "sin", "cos", "tan", "atan", "abs", "sign", "floor", "ceil", "fract", "exp", "radians", "degrees",
  "asin", "acos", "sqrt", "log", "atan2", "min", "max", "step", "pow", "mod", "clamp", "mix", "smoothstep",
]);

const ARITH: Record<string, string> = { "+": "add", "-": "sub", "*": "mul", "/": "div", "%": "mod" };

function size(t: ExprType | undefined): number {
  return t !== undefined && t.kind !== "sdf" ? t.size : 1;
}

function isNum(e: Expr): boolean {
  return e.type?.kind === "num";
}

export interface DualEmitOptions extends EmitOptions {
  /** The vars map holds dual WGSL for number-typed variables. */
  dual: DualWgsl;
}

class DualExprEmitter {
  private readonly names = new Map<string, string>();
  private readonly d: DualWgsl;
  private count = 0;

  constructor(private readonly opts: DualEmitOptions) {
    this.d = opts.dual;
    for (const [k, v] of opts.vars) {
      this.names.set(k, v);
    }
  }

  program(p: Program): string {
    for (const stmt of p.lets) {
      const value = this.expr(stmt.value);
      const name = `${this.opts.prefix}${stmt.name}`;
      this.opts.line(`let ${name} = ${value};`);
      this.names.set(stmt.name, name);
    }
    return this.expr(p.result!);
  }

  /** Binds a dual to a let, so it can be repeated in the WGSL. */
  private temp(expr: string): string {
    const name = `${this.opts.prefix}d${this.count++}`;
    this.opts.line(`let ${name} = ${expr};`);
    return name;
  }

  /** The dual expr widened from size `from` to n. */
  private widen(expr: string, from: number, n: number): string {
    return from === 1 && n > 1 ? this.d.call("splat", n, expr) : expr;
  }

  /** The plain value of a number-typed sub-expression. */
  private value(e: Expr): string {
    return `${this.expr(e)}.v`;
  }

  private expr(e: Expr): string {
    switch (e.kind) {
      case "num":
        return this.d.lift(`xm_rt(${wgslFloat(e.value)})`, 1);
      case "bool":
        return e.value ? "true" : "false";
      case "var":
        return this.names.get(e.name)!;
      case "unary":
        return e.op === "-" && isNum(e.arg) ? this.d.call("neg", size(e.type), this.expr(e.arg)) : `(${e.op}${this.expr(e.arg)})`;
      case "binary":
        return this.binary(e);
      case "swizzle":
        if (!isNum(e.base)) {
          return `${this.expr(e.base)}.${e.comps}`;
        }
        return this.d.swizzle(this.temp(this.expr(e.base)), e.comps);
      case "call":
        return this.call(e);
    }
  }

  private binary(e: Extract<Expr, { kind: "binary" }>): string {
    const n = Math.max(size(e.left.type), size(e.right.type));
    if (!isNum(e.left)) {
      return `(${this.expr(e.left)} ${e.op} ${this.expr(e.right)})`;
    }
    const op = ARITH[e.op];
    if (op !== undefined) {
      const a = this.widen(this.expr(e.left), size(e.left.type), n);
      const b = this.widen(this.expr(e.right), size(e.right.type), n);
      return this.d.call(op, n, a, b);
    }
    // a comparison of the values; WGSL compares only equal types
    const a = widen(this.value(e.left), size(e.left.type), n);
    const b = widen(this.value(e.right), size(e.right.type), n);
    return `(${a} ${e.op} ${b})`;
  }

  private call(e: Extract<Expr, { kind: "call" }>): string {
    if (!(e.callee in BUILTINS) || this.opts.vars.has(e.callee)) {
      throw new Error("shape calls have no gradient yet");
    }
    const n = size(e.type);
    const types = e.args.map((a) => a.type!);
    if (!isNum(e)) {
      // any and all: plain, on bools
      return BUILTINS[e.callee].emit(e.args.map((a) => this.expr(a)), types, e.type!);
    }
    const args = e.args.map((a) => this.expr(a));
    const wide = () => args.map((a, i) => this.widen(a, size(types[i]), n));

    if (ELEMENTWISE.has(e.callee)) {
      return this.d.call(e.callee, n, ...wide());
    }
    switch (e.callee) {
      case "length":
      case "normalize":
        return this.d.call(e.callee, size(types[0]), args[0]);
      case "distance":
      case "dot":
        return this.d.call(e.callee, size(types[0]), args[0], args[1]);
      case "cross":
        return this.d.call("cross", 3, args[0], args[1]);
      case "select": {
        const [f, t] = wide();
        const cond = args[2];
        return this.d.call(size(types[2]) === 1 ? "select" : "selectv", n, f, t, cond);
      }
      case "vec2":
      case "vec3":
      case "vec4":
        if (args.length === 1 && size(types[0]) === 1) {
          return this.d.call("splat", n, args[0]);
        }
        return this.d.construct(n, args.map((a) => this.temp(a)));
    }
    throw new Error(`no gradient for ${e.callee}`);
  }
}

/**
 * Emits a checked program in dual mode: the result is a dual of the program's type. Only call
 * this on a program that checked without errors and makes no shape calls.
 */
export function emitDualProgram(program: Program, opts: DualEmitOptions): string {
  return new DualExprEmitter(opts).program(program);
}
