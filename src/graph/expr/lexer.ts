import type { ExprError, Range } from "./types.js";

export type TokenKind = "num" | "ident" | "op" | "eof";

export interface Token {
  kind: TokenKind;
  text: string;
  range: Range;
}

// Longest operators first, so "<=" isn't read as "<" then "=".
const OPERATORS = ["&&", "||", "==", "!=", "<=", ">=", "+", "-", "*", "/", "%", "(", ")", ",", ";", ".", "=", "<", ">", "!"];

const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*/;

/** Splits a script into tokens. Errors are collected; the bad character is skipped. */
export function lex(src: string, errors: ExprError[]): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < src.length) {
    const c = src[i];

    if (c === " " || c === "\t" || c === "\n" || c === "\r") {
      i++;
      continue;
    }
    if (src.startsWith("//", i)) {
      const nl = src.indexOf("\n", i);
      i = nl < 0 ? src.length : nl + 1;
      continue;
    }

    const rest = src.slice(i);
    const num = NUMBER.exec(rest);
    if (num !== null) {
      tokens.push({ kind: "num", text: num[0], range: { start: i, end: i + num[0].length } });
      i += num[0].length;
      continue;
    }
    const ident = IDENT.exec(rest);
    if (ident !== null) {
      tokens.push({ kind: "ident", text: ident[0], range: { start: i, end: i + ident[0].length } });
      i += ident[0].length;
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (op !== undefined) {
      tokens.push({ kind: "op", text: op, range: { start: i, end: i + op.length } });
      i += op.length;
      continue;
    }

    errors.push({ message: `Unexpected character "${c}"`, range: { start: i, end: i + 1 } });
    i++;
  }

  tokens.push({ kind: "eof", text: "", range: { start: src.length, end: src.length } });
  return tokens;
}
