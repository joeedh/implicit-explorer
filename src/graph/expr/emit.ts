import { BUILTINS, widen } from "./builtins.js";
import type { Expr, Program } from "./parser.js";
import type { ExprType } from "./types.js";

export interface EmitOptions {
  /** WGSL for each variable: the inputs and built-in variables. */
  vars: ReadonlyMap<string, string>;
  /** Prefix for the script's lets, unique per emission so two scripts in one function don't clash. */
  prefix: string;
  /** Appends a WGSL statement before the one being built. */
  line(stmt: string): void;
  /** Evaluates shape input `name` at point (WGSL), returning the SdfHit variable holding the result. */
  sdfCall(name: string, point: string): string;
}

/** A WGSL f32 literal for v. */
export function wgslFloat(v: number): string {
  if (Number.isInteger(v) && Math.abs(v) < 1e15) {
    return `${v}.0`;
  }
  const s = String(v);
  return s.includes(".") || s.includes("e") ? s : `${s}.0`;
}

function size(t: ExprType | undefined): number {
  return t !== undefined && t.kind !== "sdf" ? t.size : 1;
}

class Emitter {
  private readonly names = new Map<string, string>();

  constructor(private readonly opts: EmitOptions) {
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

  private expr(e: Expr): string {
    switch (e.kind) {
      case "num":
        // A plain user function is never const-evaluated, so WGSL can't reject a
        // constant expression like 1.0 / 0.0 at compile time.
        return `xm_rt(${wgslFloat(e.value)})`;
      case "bool":
        return e.value ? "true" : "false";
      case "var":
        return this.names.get(e.name)!;
      case "unary":
        return `(${e.op}${this.expr(e.arg)})`;
      case "binary":
        return this.binary(e);
      case "swizzle":
        return `${this.expr(e.base)}.${e.comps}`;
      case "call": {
        if (!(e.callee in BUILTINS) || this.opts.vars.has(e.callee)) {
          const hit = this.opts.sdfCall(e.callee, this.expr(e.args[0]));
          return `${hit}.d`;
        }
        const args = e.args.map((a) => this.expr(a));
        return BUILTINS[e.callee].emit(
          args,
          e.args.map((a) => a.type!),
          e.type!
        );
      }
    }
  }

  private binary(e: Extract<Expr, { kind: "binary" }>): string {
    let a = this.expr(e.left);
    let b = this.expr(e.right);
    const n = Math.max(size(e.left.type), size(e.right.type));

    if (e.op === "%") {
      a = widen(a, size(e.left.type), n);
      b = widen(b, size(e.right.type), n);
      return `xm_mod${n}(${a}, ${b})`;
    }
    // WGSL mixes scalars and vectors only in arithmetic; comparisons need equal types.
    if (!"+-*/".includes(e.op) && e.left.type?.kind === "num") {
      a = widen(a, size(e.left.type), n);
      b = widen(b, size(e.right.type), n);
    }
    return `(${a} ${e.op} ${b})`;
  }
}

/**
 * Emits a checked program. The lets go out through opts.line; the return value is the WGSL
 * expression for the result. Only call this on a program that checked without errors.
 */
export function emitProgram(program: Program, opts: EmitOptions): string {
  return new Emitter(opts).program(program);
}
