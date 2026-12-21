import type { Range, SourceFile } from "./messages.js";

export type TokenKind = "num" | "ident" | "str" | "color" | "op" | "eof";

export interface Token {
  kind: TokenKind;
  /** For a string, its contents without the quotes. */
  text: string;
  range: Range;
  /** The "///" comment above it. */
  doc?: string;
}

// Longest operators first, so "<=" isn't read as "<" then "=".
const OPERATORS = [
  ..."&& || == != <= >=".split(" "),
  ..."+ - * / % & ( ) [ ] { } , ; : . = < > !".split(" "),
];

const NUMBER = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const IDENT = /[A-Za-z_][A-Za-z0-9_]*/y;
const COLOR = /#[0-9A-Za-z]*/y;
const STRING = /"[^"\n]*"/y;
const DOC = /\/\/\/(?!\/)([^\n]*)/g;
const SPACE = /(?:\s|\/\/[^\n]*)+/y;

/** Splits a scene into tokens. Errors are reported and the bad text is skipped. */
export function lex(file: SourceFile, error: (message: string, range: Range) => void): Token[] {
  const { source } = file;
  const tokens: Token[] = [];
  let i = 0;
  let doc = "";

  const at = (start: number, end: number): Range => ({ file, start, end });
  const match = (re: RegExp): string | undefined => {
    re.lastIndex = i;
    return re.exec(source)?.[0];
  };
  const push = (kind: TokenKind, length: number, text: string) => {
    tokens.push({ kind, text, range: at(i, i + length), doc: doc !== "" ? doc : undefined });
    doc = "";
    i += length;
  };

  while (i < source.length) {
    const space = match(SPACE);
    if (space !== undefined) {
      i += space.length;
      doc = [...space.matchAll(DOC)].map((m) => m[1].trim()).join(" ");
      continue;
    }
    const num = match(NUMBER);
    if (num !== undefined) {
      push("num", num.length, num);
      continue;
    }
    const ident = match(IDENT);
    if (ident !== undefined) {
      push("ident", ident.length, ident);
      continue;
    }
    const str = match(STRING);
    if (str !== undefined) {
      push("str", str.length, str.slice(1, -1));
      continue;
    }
    const color = match(COLOR);
    if (color !== undefined) {
      if (!/^#[0-9A-Fa-f]{6}$/.test(color)) {
        error("A color is # and six hex digits, such as #c87f4a", at(i, i + color.length));
      }
      push("color", color.length, color);
      continue;
    }
    const op = OPERATORS.find((o) => source.startsWith(o, i));
    if (op !== undefined) {
      push("op", op.length, op);
      continue;
    }
    if (source[i] === '"') {
      const nl = source.indexOf("\n", i);
      const end = nl < 0 ? source.length : nl;
      error("This text has no closing quote on its line", at(i, end));
      push("str", end - i, source.slice(i + 1, end));
      continue;
    }
    error(`Unexpected character "${source[i]}"`, at(i, i + 1));
    i++;
  }

  tokens.push({ kind: "eof", text: "", range: at(source.length, source.length) });
  return tokens;
}
