import type { Range } from "./messages.js";

export interface Arg {
  /** Undefined for a positional argument. */
  name: string | undefined;
  value: Expr;
  range: Range;
}

export interface Let {
  name: string;
  nameRange: Range;
  value: Expr;
}

export type Expr = { range: Range } & (
  | { kind: "num"; value: number }
  | { kind: "bool"; value: boolean }
  | { kind: "str"; value: string }
  | { kind: "color"; hex: string }
  | { kind: "var"; name: string }
  | { kind: "unary"; op: "-" | "!"; arg: Expr }
  | { kind: "binary"; op: string; left: Expr; right: Expr }
  /** `[a, b, c]`: a vector, or a list to loop over. */
  | { kind: "list"; items: Expr[] }
  /** `f(args)`, or `self.f(args)`, which puts self first. */
  | { kind: "call"; callee: string; calleeRange: Range; self: Expr | undefined; args: Arg[] }
  /** `base.name` with no parentheses: a component or an output. */
  | { kind: "member"; base: Expr; name: string; nameRange: Range }
  /** Only allowed as an argument. */
  | { kind: "for"; name: string; nameRange: Range; over: Expr; body: Expr }
  | { kind: "block"; lets: Let[]; result: Expr });

export interface Param {
  name: string;
  nameRange: Range;
  /** The written type, in a group. */
  type: { name: string; range: Range } | undefined;
  value: Expr | undefined;
  doc: string | undefined;
}

/** A group in a file of the app's, and what the scene calls it. */
export interface UsedName {
  ref: string;
  refRange: Range;
  name: string;
  nameRange: Range;
}

export type Statement = { range: Range } & (
  | ({ kind: "let" } & Let)
  | { kind: "material"; name: string; nameRange: Range; title: string | undefined; value: Expr }
  | { kind: "fn"; name: string; nameRange: Range; params: Param[]; body: Expr }
  | {
      kind: "group";
      name: string;
      nameRange: Range;
      shader: boolean;
      doc: string | undefined;
      params: Param[];
      lets: Let[];
      /** One result, or the named ones of `{ shape: a, top: b }`. */
      result: Expr | Let[];
    }
  | { kind: "import"; names: { name: string; range: Range }[]; path: string; pathRange: Range }
  | { kind: "use"; groups: UsedName[]; path: string; pathRange: Range }
  | { kind: "render"; settings: Let[] }
  | { kind: "out"; value: Expr }
  /** A statement that defines a name and has a syntax error, already reported. */
  | { kind: "failed"; name: string; nameRange: Range }
);
