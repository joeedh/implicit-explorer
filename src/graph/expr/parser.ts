import { lex, type Token } from "./lexer.js";
import type { ExprError, ExprType, Range } from "./types.js";

export type Expr =
  | { kind: "num"; value: number; range: Range; type?: ExprType }
  | { kind: "bool"; value: boolean; range: Range; type?: ExprType }
  | { kind: "var"; name: string; range: Range; type?: ExprType }
  | { kind: "unary"; op: "-" | "!"; arg: Expr; range: Range; type?: ExprType }
  | { kind: "binary"; op: string; left: Expr; right: Expr; range: Range; type?: ExprType }
  | { kind: "call"; callee: string; calleeRange: Range; args: Expr[]; range: Range; type?: ExprType }
  | { kind: "swizzle"; base: Expr; comps: string; range: Range; type?: ExprType };

export interface LetStmt {
  name: string;
  nameRange: Range;
  value: Expr;
}

export interface Program {
  lets: LetStmt[];
  /** Undefined only when the script failed to parse. */
  result: Expr | undefined;
}

// Binding power of each binary operator; higher binds tighter.
const BINARY_POWER: Record<string, number> = {
  "||": 1,
  "&&": 2,
  "==": 3,
  "!=": 3,
  "<": 4,
  "<=": 4,
  ">": 4,
  ">=": 4,
  "+": 5,
  "-": 5,
  "*": 6,
  "/": 6,
  "%": 6,
};
const UNARY_POWER = 7;

class ParseError extends Error {
  constructor(
    message: string,
    readonly range: Range
  ) {
    super(message);
  }
}

function span(a: Range, b: Range): Range {
  return { start: a.start, end: b.end };
}

class Parser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.pos];
  }

  private next(): Token {
    const t = this.tokens[this.pos];
    if (t.kind !== "eof") {
      this.pos++;
    }
    return t;
  }

  private isOp(text: string): boolean {
    const t = this.peek();
    return t.kind === "op" && t.text === text;
  }

  private expectOp(text: string, what: string): Token {
    const t = this.peek();
    if (t.kind !== "op" || t.text !== text) {
      throw new ParseError(`Expected "${text}" ${what}`, t.range);
    }
    return this.next();
  }

  program(): Program {
    const lets: LetStmt[] = [];

    while (this.peek().kind === "ident" && this.peek().text === "let") {
      this.next();
      const name = this.next();
      if (name.kind !== "ident") {
        throw new ParseError("Expected a name after let", name.range);
      }
      this.expectOp("=", "after the let name");
      const value = this.expr(0);
      this.expectOp(";", "at the end of the let");
      lets.push({ name: name.text, nameRange: name.range, value });
    }

    if (this.peek().kind === "eof") {
      throw new ParseError("The script must end with an expression: its result", this.peek().range);
    }
    const result = this.expr(0);
    if (this.isOp(";")) {
      this.next();
    }
    const tail = this.peek();
    if (tail.kind !== "eof") {
      throw new ParseError(
        tail.text === "let" ? "let must come before the result expression" : `Unexpected "${tail.text}"`,
        tail.range
      );
    }
    return { lets, result };
  }

  private expr(minPower: number): Expr {
    let left = this.prefix();

    for (;;) {
      const t = this.peek();
      const power = t.kind === "op" ? BINARY_POWER[t.text] : undefined;
      if (power === undefined || power <= minPower) {
        return left;
      }
      this.next();
      const right = this.expr(power);
      left = { kind: "binary", op: t.text, left, right, range: span(left.range, right.range) };
    }
  }

  private prefix(): Expr {
    const t = this.next();

    if (t.kind === "op" && (t.text === "-" || t.text === "!")) {
      const arg = this.expr(UNARY_POWER - 1);
      return this.postfix({ kind: "unary", op: t.text, arg, range: span(t.range, arg.range) });
    }
    if (t.kind === "op" && t.text === "(") {
      const inner = this.expr(0);
      const close = this.expectOp(")", "to close the parenthesis");
      return this.postfix({ ...inner, range: span(t.range, close.range) });
    }
    if (t.kind === "num") {
      return this.postfix({ kind: "num", value: Number(t.text), range: t.range });
    }
    if (t.kind === "ident") {
      if (t.text === "true" || t.text === "false") {
        return this.postfix({ kind: "bool", value: t.text === "true", range: t.range });
      }
      if (this.isOp("(")) {
        this.next();
        const args: Expr[] = [];
        if (!this.isOp(")")) {
          for (;;) {
            args.push(this.expr(0));
            if (!this.isOp(",")) {
              break;
            }
            this.next();
          }
        }
        const close = this.expectOp(")", "to close the argument list");
        return this.postfix({
          kind: "call",
          callee: t.text,
          calleeRange: t.range,
          args,
          range: span(t.range, close.range),
        });
      }
      return this.postfix({ kind: "var", name: t.text, range: t.range });
    }

    throw new ParseError(t.kind === "eof" ? "Unexpected end of script" : `Unexpected "${t.text}"`, t.range);
  }

  private postfix(base: Expr): Expr {
    while (this.isOp(".")) {
      this.next();
      const comps = this.next();
      if (comps.kind !== "ident") {
        throw new ParseError("Expected components after the dot, such as .xy", comps.range);
      }
      base = { kind: "swizzle", base, comps: comps.text, range: span(base.range, comps.range) };
    }
    return base;
  }
}

/** Parses a script. On a syntax error the program has no result and errors has one entry. */
export function parse(src: string, errors: ExprError[]): Program {
  const tokens = lex(src, errors);
  try {
    return new Parser(tokens).program();
  } catch (e) {
    if (e instanceof ParseError) {
      errors.push({ message: e.message, range: e.range });
      return { lets: [], result: undefined };
    }
    throw e;
  }
}
