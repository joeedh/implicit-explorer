import { checkProgram, type CheckedProgram } from "./check.js";
import { parse, type Expr, type Program } from "./parser.js";
import type { ExprError, ExprType } from "./types.js";

export { emitProgram, wgslFloat, type EmitOptions } from "./emit.js";
export { emitDualProgram, type DualEmitOptions } from "./dual.js";
export { helperPrelude, BUILTINS } from "./builtins.js";
export { checkProgram, nameProblem } from "./check.js";
export type { Expr as ScriptExpr } from "./parser.js";
export * from "./types.js";

export interface ScriptResult extends CheckedProgram {
  errors: ExprError[];
}

/** Parses and type-checks an expression script against its variables. */
export function checkScript(src: string, vars: ReadonlyMap<string, ExprType>): ScriptResult {
  const errors: ExprError[] = [];
  const program = parse(src, errors);
  if (program.result === undefined || errors.length > 0) {
    return { program, resultType: undefined, errors };
  }
  return { ...checkProgram(program, vars, errors), errors };
}

/** The variables and functions a program refers to, by name. */
export function referencedNames(program: Program): Set<string> {
  const names = new Set<string>();
  const walk = (e: Expr) => {
    switch (e.kind) {
      case "var":
        names.add(e.name);
        break;
      case "unary":
        walk(e.arg);
        break;
      case "binary":
        walk(e.left);
        walk(e.right);
        break;
      case "swizzle":
        walk(e.base);
        break;
      case "call":
        names.add(e.callee);
        e.args.forEach(walk);
        break;
    }
  };
  program.lets.forEach((s) => walk(s.value));
  if (program.result !== undefined) {
    walk(program.result);
  }
  return names;
}

/** "line 2, col 5" for an offset into src, for messages shown outside the script editor. */
export function describeOffset(src: string, offset: number): string {
  const before = src.slice(0, offset);
  const line = before.split("\n").length;
  const col = offset - before.lastIndexOf("\n");
  return `line ${line}, col ${col}`;
}
