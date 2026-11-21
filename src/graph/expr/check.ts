import { BUILTINS } from "./builtins.js";
import type { Expr, Program } from "./parser.js";
import { BOOL, F32, typeLabel, vecType, type ExprError, type ExprType } from "./types.js";

const MAX_F32 = 3.4028234663852886e38;
const SWIZZLE_SETS = ["xyzw", "rgba"];
const RESERVED = new Set(["let", "true", "false"]);

/** Whether name may be used as an input or let name. */
export function nameProblem(name: string, taken: ReadonlySet<string>): string | undefined {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    return `"${name}" isn't a valid name: use letters, digits and _, not starting with a digit`;
  }
  if (RESERVED.has(name) || name in BUILTINS) {
    return `"${name}" is a built-in name`;
  }
  if (taken.has(name)) {
    return `"${name}" is already defined`;
  }
  return undefined;
}

class Checker {
  constructor(
    private readonly vars: Map<string, ExprType>,
    private readonly errors: ExprError[]
  ) {}

  private fail(e: Expr, message: string): ExprType | undefined {
    this.errors.push({ message, range: e.range });
    return undefined;
  }

  /** Annotates e and its children with types; undefined after reporting an error. */
  check(e: Expr): ExprType | undefined {
    const t = this.infer(e);
    e.type = t;
    return t;
  }

  private infer(e: Expr): ExprType | undefined {
    switch (e.kind) {
      case "num":
        if (!Number.isFinite(e.value) || Math.abs(e.value) > MAX_F32) {
          return this.fail(e, "This number is too large for a float");
        }
        return F32;
      case "bool":
        return BOOL;
      case "var": {
        const t = this.vars.get(e.name);
        if (t === undefined) {
          return this.fail(e, `Unknown name "${e.name}"`);
        }
        if (t.kind === "sdf") {
          return this.fail(e, `"${e.name}" is a shape input; evaluate it at a point, as ${e.name}(p)`);
        }
        return t;
      }
      case "unary": {
        const a = this.check(e.arg);
        if (a === undefined) {
          return undefined;
        }
        if (e.op === "-" && a.kind !== "num") {
          return this.fail(e, `Can't negate a ${typeLabel(a)}`);
        }
        if (e.op === "!" && a.kind !== "bool") {
          return this.fail(e, `"!" needs a bool, not a ${typeLabel(a)}`);
        }
        return a;
      }
      case "binary":
        return this.binary(e);
      case "call":
        return this.call(e);
      case "swizzle":
        return this.swizzle(e);
    }
  }

  private binary(e: Extract<Expr, { kind: "binary" }>): ExprType | undefined {
    const a = this.check(e.left);
    const b = this.check(e.right);
    if (a === undefined || b === undefined || a.kind === "sdf" || b.kind === "sdf") {
      return undefined;
    }

    if (e.op === "&&" || e.op === "||") {
      if (a.kind !== "bool" || b.kind !== "bool" || a.size !== 1 || b.size !== 1) {
        return this.fail(e, `"${e.op}" combines two bools; for bool vectors use any(), all() or select()`);
      }
      return BOOL;
    }

    const sameKindBool = (e.op === "==" || e.op === "!=") && a.kind === "bool" && b.kind === "bool";
    if (!sameKindBool && (a.kind !== "num" || b.kind !== "num")) {
      return this.fail(e, `"${e.op}" needs numbers, not ${typeLabel(a)} and ${typeLabel(b)}`);
    }
    if (a.size !== b.size && a.size !== 1 && b.size !== 1) {
      return this.fail(e, `Can't combine ${typeLabel(a)} and ${typeLabel(b)} with "${e.op}"`);
    }
    if (sameKindBool && a.size !== b.size) {
      return this.fail(e, `Can't compare ${typeLabel(a)} and ${typeLabel(b)}`);
    }

    const n = Math.max(a.size, b.size);
    const arithmetic = "+-*/%".includes(e.op);
    return vecType(arithmetic ? "num" : "bool", n);
  }

  private call(e: Extract<Expr, { kind: "call" }>): ExprType | undefined {
    const input = this.vars.get(e.callee);
    if (input?.kind === "sdf") {
      const arg = e.args.length === 1 ? this.check(e.args[0]) : undefined;
      if (e.args.length !== 1) {
        return this.fail(e, `${e.callee}(point) takes one vec3 point`);
      }
      if (arg === undefined) {
        return undefined;
      }
      if (arg.kind !== "num" || arg.size !== 3) {
        return this.fail(e.args[0], `${e.callee}(point) takes a vec3 point, not a ${typeLabel(arg)}`);
      }
      return F32;
    }

    const builtin = BUILTINS[e.callee];
    if (builtin === undefined) {
      this.errors.push({
        message: input !== undefined ? `"${e.callee}" isn't a function` : `Unknown function "${e.callee}"`,
        range: e.calleeRange,
      });
      return undefined;
    }

    const args: ExprType[] = [];
    for (const a of e.args) {
      const t = this.check(a);
      if (t === undefined) {
        return undefined;
      }
      args.push(t);
    }
    const result = builtin.check(args);
    return typeof result === "string" ? this.fail(e, `${result}. Usage: ${builtin.signature}`) : result;
  }

  private swizzle(e: Extract<Expr, { kind: "swizzle" }>): ExprType | undefined {
    const base = this.check(e.base);
    if (base === undefined || base.kind === "sdf") {
      return undefined;
    }
    if (base.size === 1) {
      return this.fail(e, `Can't take components of a float; build a vector with vec3(x) instead`);
    }
    if (e.comps.length > 4) {
      return this.fail(e, "A swizzle takes at most 4 components");
    }
    const set = SWIZZLE_SETS.find((s) => s.includes(e.comps[0]));
    if (set === undefined || [...e.comps].some((c) => !set.includes(c))) {
      return this.fail(e, `".${e.comps}" mixes or misspells components; use letters from xyzw or from rgba`);
    }
    if ([...e.comps].some((c) => set.indexOf(c) >= base.size)) {
      return this.fail(e, `A ${typeLabel(base)} has no component in ".${e.comps}"`);
    }
    return vecType(base.kind, e.comps.length);
  }
}

export interface CheckedProgram {
  program: Program;
  /** The result's type, when the program checked without errors. */
  resultType: ExprType | undefined;
}

/**
 * Type-checks a parsed program against its variables (inputs and built-in variables).
 * Lets extend the variables in order. Each error carries the range of the code at fault.
 */
export function checkProgram(program: Program, vars: ReadonlyMap<string, ExprType>, errors: ExprError[]): CheckedProgram {
  const scope = new Map(vars);
  const checker = new Checker(scope, errors);
  const before = errors.filter((e) => !e.warning).length;

  for (const stmt of program.lets) {
    const problem = nameProblem(stmt.name, new Set(scope.keys()));
    if (problem !== undefined) {
      errors.push({ message: problem, range: stmt.nameRange });
    }
    const t = checker.check(stmt.value);
    // An unknown type still defines the name, so later uses don't report a second error.
    scope.set(stmt.name, t ?? F32);
  }

  const resultType = program.result !== undefined ? checker.check(program.result) : undefined;
  const failed = errors.filter((e) => !e.warning).length > before;
  return { program, resultType: failed ? undefined : resultType };
}
