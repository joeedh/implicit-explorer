import { checkProgram, type CheckedProgram } from "./check.js";
import { parse } from "./parser.js";
import type { ExprError, ExprType } from "./types.js";

export { emitProgram, wgslFloat, type EmitOptions } from "./emit.js";
export { helperPrelude, BUILTINS } from "./builtins.js";
export { nameProblem } from "./check.js";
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

/** "line 2, col 5" for an offset into src, for messages shown outside the script editor. */
export function describeOffset(src: string, offset: number): string {
  const before = src.slice(0, offset);
  const line = before.split("\n").length;
  const col = offset - before.lastIndexOf("\n");
  return `line ${line}, col ${col}`;
}
