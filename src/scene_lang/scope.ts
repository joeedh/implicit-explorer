import type { Statement } from "./ast.js";
import type { Range } from "./messages.js";
import type { GroupFunction, Value } from "./values.js";

/** A name's definition. Scopes are linked lists that never change, so an fn keeps the one it was defined in. */
export interface Entry {
  name: string;
  value: Value | FnValue | GroupFunction;
  range: Range | undefined;
  /** Names of one block or statement list share a level, and can't repeat in it. */
  level: number;
  parent: Entry | undefined;
  used: boolean;
}

export interface FnValue {
  kind: "fn";
  decl: Extract<Statement, { kind: "fn" }>;
  scope: Entry | undefined;
}

export type Scope = Entry | undefined;

function isCallable(v: Entry["value"]): v is FnValue | GroupFunction {
  return v.kind === "fn" || v.kind === "group";
}

/** The value under a name that math can keep: scripts call their inputs and lets by it. */
export function named(v: Entry["value"], name: string): Entry["value"] {
  switch (v.kind) {
    case "num":
    case "vec":
    case "wire":
      return { ...v, name };
    case "field":
      return v.expr.kind === "let" ? v : { ...v, expr: { kind: "let", name, value: v.expr }, wire: undefined };
    default:
      return v;
  }
}

/** The nearest definition of a name, among functions or among everything else. */
export function lookup(scope: Scope, name: string, wantFn: boolean): Entry | undefined {
  for (let e = scope; e !== undefined; e = e.parent) {
    if (e.name === name && isCallable(e.value) === wantFn) {
      e.used = true;
      return e;
    }
  }
  return undefined;
}

/** Every name that lookup finds. */
export function namesIn(scope: Scope, fns: boolean): string[] {
  const out: string[] = [];
  for (let e = scope; e !== undefined; e = e.parent) {
    if (isCallable(e.value) === fns) {
      out.push(e.name);
    }
  }
  return out;
}
