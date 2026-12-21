import type { Arg, Expr, Let, Param, Statement, UsedName } from "./ast.js";
import { lex, type Token } from "./lexer.js";
import { suggest, type Range, type SourceFile } from "./messages.js";

// Binding power of each binary operator; higher binds tighter. All are left associative.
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
  "&": 6,
};
const UNARY_POWER = 7;

const STATEMENTS = ["let", "material", "fn", "group", "shader", "import", "use", "render", "out"];
const RESERVED = new Set([...STATEMENTS, "for", "in", "true", "false"]);

/** The types a group's parameter can be given. */
const TYPES = ["float", "vec3", "color", "shape", "surface", "material"];

class ParseError extends Error {
  constructor(
    message: string,
    readonly range: Range
  ) {
    super(message);
  }
}

function span(a: Range, b: Range): Range {
  return { file: a.file, start: a.start, end: b.end };
}

class Parser {
  private pos = 0;

  constructor(
    private readonly tokens: Token[],
    private readonly error: (message: string, range: Range) => void
  ) {}

  private peek(ahead = 0): Token {
    return this.tokens[Math.min(this.pos + ahead, this.tokens.length - 1)];
  }

  private next(): Token {
    const t = this.peek();
    if (t.kind !== "eof") {
      this.pos++;
    }
    return t;
  }

  /** The last token taken. */
  private last(): Range {
    return this.tokens[Math.max(0, this.pos - 1)].range;
  }

  private isOp(text: string, ahead = 0): boolean {
    const t = this.peek(ahead);
    return t.kind === "op" && t.text === text;
  }

  private isWord(text: string): boolean {
    const t = this.peek();
    return t.kind === "ident" && t.text === text;
  }

  private takeOp(text: string): boolean {
    const is = this.isOp(text);
    if (is) {
      this.next();
    }
    return is;
  }

  private expectOp(text: string, what: string): Token {
    if (!this.isOp(text)) {
      // a missing ";" or ")" belongs to the end of what's there, which may be lines above the next token
      const at = text === ";" || text === ")" ? { ...this.last(), start: this.last().end - 1 } : this.peek().range;
      throw new ParseError(`Expected "${text}" ${what}${this.found()}`, at);
    }
    return this.next();
  }

  private found(): string {
    const t = this.peek();
    return t.kind === "eof" ? ", but the scene ends here" : `, not "${t.text}"`;
  }

  private name(what: string): Token {
    const t = this.peek();
    if (t.kind !== "ident") {
      throw new ParseError(`Expected ${what}${this.found()}`, t.range);
    }
    this.next();
    if (RESERVED.has(t.text)) {
      throw new ParseError(`"${t.text}" is a word of the language and can't be a name`, t.range);
    }
    // names become keys of plain objects in the graph
    if (t.text in {}) {
      throw new ParseError(`"${t.text}" can't be a name`, t.range);
    }
    return t;
  }

  /** One expression, up to the end of the text. */
  whole(): Expr | undefined {
    try {
      const e = this.expr(0);
      if (this.peek().kind !== "eof") {
        throw new ParseError(`Unexpected "${this.peek().text}"`, this.peek().range);
      }
      return e;
    } catch (e) {
      if (!(e instanceof ParseError)) {
        throw e;
      }
      this.error(e.message, e.range);
      return undefined;
    }
  }

  /** Every statement that parses. After an error it goes on with the next statement. */
  scene(): Statement[] {
    const out: Statement[] = [];
    while (this.peek().kind !== "eof") {
      const from = this.pos;
      try {
        out.push(this.statement());
      } catch (e) {
        if (!(e instanceof ParseError)) {
          throw e;
        }
        this.error(e.message, e.range);
        out.push(...this.failed(from));
        this.recover(from);
      }
    }
    return out;
  }

  /** Skips to after the ";" that ends the statement starting at token from, or to the next statement. */
  private recover(from: number) {
    const errorAt = this.pos;
    this.pos = from;
    let braces = 0;
    while (this.peek().kind !== "eof") {
      const t = this.next();
      braces += t.kind !== "op" ? 0 : t.text === "{" ? 1 : t.text === "}" ? -1 : 0;
      const n = this.peek();
      // only blocks have ";" and let inside them, so an unclosed parenthesis doesn't matter
      const ends = braces <= 0 && t.kind === "op" && t.text === ";";
      const starts = n.kind === "ident" && STATEMENTS.includes(n.text) && (braces <= 0 || n.text !== "let") && t.text !== ":";
      if (this.pos >= errorAt && (ends || starts)) {
        return;
      }
    }
  }

  /** What stands for a statement that failed: its names, if it got that far. */
  private failed(from: number): Statement[] {
    const word = this.tokens[from];
    const failed = (t: Token): Statement => ({ kind: "failed", name: t.text, nameRange: t.range, range: span(word.range, t.range) });
    if (word.kind === "ident" && (word.text === "import" || word.text === "use")) {
      const end = this.tokens.findIndex((t, i) => i > from && (t.kind === "eof" || t.text === ";" || t.text === "from"));
      const names = this.tokens.slice(from + 1, end).filter((t, i, all) => t.kind === "ident" && t.text !== "as" && all[i + 1]?.text !== "as");
      return names.filter((t) => !RESERVED.has(t.text)).map(failed);
    }
    const name = this.tokens[Math.min(from + (word.text === "shader" ? 2 : 1), this.tokens.length - 1)];
    const defines = word.kind === "ident" && ["let", "material", "fn", "group", "shader"].includes(word.text) && name.kind === "ident" && !RESERVED.has(name.text);
    return defines ? [failed(name)] : [];
  }

  private statement(): Statement {
    const t = this.next();
    const word = t.kind === "ident" ? t.text : "";
    switch (word) {
      case "let": {
        const l = this.letRest();
        return { kind: "let", ...l, range: span(t.range, this.last()) };
      }
      case "material": {
        const name = this.name("a name after material");
        const title = this.peek().kind === "str" ? this.next().text : undefined;
        this.expectOp("=", "after the material's name");
        const value = this.expr(0);
        this.end(value);
        return { kind: "material", name: name.text, nameRange: name.range, title, value, range: span(t.range, this.last()) };
      }
      case "fn":
        return this.fn(t);
      case "shader":
        if (!this.isWord("group")) {
          throw new ParseError('Expected "group" after shader', this.peek().range);
        }
        this.next();
        return this.group(t, true);
      case "group":
        return this.group(t, false);
      case "import":
        return this.importRest(t);
      case "use":
        return this.useRest(t);
      case "render": {
        const settings = this.settings("after render", "setting");
        this.takeOp(";");
        return { kind: "render", settings, range: span(t.range, this.last()) };
      }
      case "out": {
        const value = this.expr(0);
        this.end(value);
        return { kind: "out", value, range: span(t.range, this.last()) };
      }
    }
    if (word !== "" && this.isOp("=")) {
      throw new ParseError(`Write "let ${word} = ..." to name something`, t.range);
    }
    throw new ParseError(`Expected a statement (${STATEMENTS.join(", ")}), not "${t.text}"${suggest(word, STATEMENTS)}`, t.range);
  }

  /** The ";" after a statement or let, optional when it ends with a block. */
  private end(value: Expr) {
    if (value.kind === "block") {
      this.takeOp(";");
    } else {
      this.expectOp(";", "to end this");
    }
  }

  private letRest(): Let {
    const name = this.name("a name after let");
    this.expectOp("=", "after the name");
    const value = this.expr(0);
    this.end(value);
    return { name: name.text, nameRange: name.range, value };
  }

  private fn(start: Token): Statement {
    const name = this.name("a name after fn");
    const params = this.params("fn");
    let body: Expr;
    if (this.isOp("{")) {
      body = this.block();
      this.takeOp(";");
    } else {
      this.expectOp("=", 'or "{" before the fn\'s body');
      body = this.expr(0);
      this.end(body);
    }
    return { kind: "fn", name: name.text, nameRange: name.range, params, body, range: span(start.range, this.last()) };
  }

  private params(of: "fn" | "group"): Param[] {
    this.expectOp("(", `after the ${of}'s name`);
    const params: Param[] = [];
    while (!this.isOp(")")) {
      const p = this.name("a parameter name");
      if (params.some((q) => q.name === p.text)) {
        this.error(`There are two parameters named "${p.text}"`, p.range);
      }
      let type: Param["type"];
      if (this.takeOp(":")) {
        const t = this.next();
        if (of === "fn") {
          throw new ParseError("An fn's parameters have no types; they take anything", t.range);
        }
        if (t.kind !== "ident" || !TYPES.includes(t.text)) {
          throw new ParseError(`A parameter's type is one of ${TYPES.join(", ")}`, t.range);
        }
        type = { name: t.text, range: t.range };
      }
      params.push({ name: p.text, nameRange: p.range, type, value: this.takeOp("=") ? this.expr(0) : undefined, doc: p.doc });
      if (!this.takeOp(",")) {
        break;
      }
    }
    this.expectOp(")", "after the parameters");
    return params;
  }

  private group(start: Token, shader: boolean): Statement {
    const name = this.name("a name after group");
    const params = this.params("group");
    let lets: Let[] = [];
    let result: Expr | Let[];
    if (this.isOp("{")) {
      this.next();
      lets = this.lets();
      const named = this.isOp("{") && this.peek(1).kind === "ident" && this.isOp(":", 2);
      result = named ? this.settings("to open the group's results", "output") : this.result();
      this.takeOp(";");
      this.expectOp("}", "after the group's result");
      this.takeOp(";");
    } else {
      this.expectOp("=", 'or "{" before the group\'s body');
      result = this.expr(0);
      this.end(result);
    }
    return { kind: "group", name: name.text, nameRange: name.range, shader, doc: start.doc, params, lets, result, range: span(start.range, this.last()) };
  }

  private importRest(start: Token): Statement {
    const names: { name: string; range: Range }[] = [];
    do {
      const n = this.name("a name to import");
      names.push({ name: n.text, range: n.range });
    } while (this.takeOp(","));
    return { kind: "import", names, ...this.from('import a, b from "file.scene";'), range: span(start.range, this.last()) };
  }

  private useRest(start: Token): Statement {
    const groups: UsedName[] = [];
    do {
      const ref = this.peek().kind === "str" ? this.next() : this.name("a group to use");
      let name = ref;
      if (this.isWord("as")) {
        this.next();
        name = this.name("a name after as");
      } else if (ref.kind === "str") {
        throw new ParseError(`Give the group a name: use "${ref.text}" as name from ...`, ref.range);
      }
      groups.push({ ref: ref.text, refRange: ref.range, name: name.text, nameRange: name.range });
    } while (this.takeOp(","));
    return { kind: "use", groups, ...this.from('use a, b as c from "file.implicit";'), range: span(start.range, this.last()) };
  }

  /** The end of import and use: `from "file";` */
  private from(example: string): { path: string; pathRange: Range } {
    const from = this.next();
    if (from.kind !== "ident" || from.text !== "from") {
      throw new ParseError(`Expected "from" after the names, as in ${example}`, from.range);
    }
    const path = this.next();
    if (path.kind !== "str") {
      throw new ParseError("Expected a file in quotes after from", path.range);
    }
    this.expectOp(";", "to end this");
    return { path: path.text, pathRange: path.range };
  }

  /** `{ name: value, ... }` */
  private settings(open: string, what: string): Let[] {
    this.expectOp("{", open);
    const out: Let[] = [];
    while (!this.isOp("}")) {
      const name = this.name(`the ${what}'s name`);
      this.expectOp(":", `after the ${what}'s name`);
      out.push({ name: name.text, nameRange: name.range, value: this.expr(0) });
      if (!this.takeOp(",")) {
        break;
      }
    }
    this.expectOp("}", `after the last ${what}`);
    return out;
  }

  private lets(): Let[] {
    const lets: Let[] = [];
    while (this.isWord("let")) {
      this.next();
      lets.push(this.letRest());
    }
    return lets;
  }

  /** What a block's lets lead up to. */
  private result(): Expr {
    if (this.isOp("}")) {
      throw new ParseError("A block must end with an expression: its result", this.peek().range);
    }
    const result = this.expr(0);
    this.takeOp(";");
    if (this.isWord("let")) {
      throw new ParseError("let must come before the block's result", this.peek().range);
    }
    return result;
  }

  private block(): Expr {
    const open = this.expectOp("{", "to open the block");
    const lets = this.lets();
    const result = this.result();
    const close = this.expectOp("}", "after the block's result");
    return { kind: "block", lets, result, range: span(open.range, close.range) };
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
    const t = this.peek();
    if (t.kind === "op" && (t.text === "-" || t.text === "!")) {
      this.next();
      const arg = this.expr(UNARY_POWER - 1);
      return { kind: "unary", op: t.text, arg, range: span(t.range, arg.range) };
    }
    return this.postfix(this.primary());
  }

  private primary(): Expr {
    if (this.isOp("{")) {
      return this.block();
    }
    const t = this.next();
    switch (t.kind) {
      case "num":
        return { kind: "num", value: Number(t.text), range: t.range };
      case "str":
        return { kind: "str", value: t.text, range: t.range };
      case "color":
        return { kind: "color", hex: t.text, range: t.range };
      case "ident":
        if (t.text === "true" || t.text === "false") {
          return { kind: "bool", value: t.text === "true", range: t.range };
        }
        if (t.text === "for") {
          throw new ParseError("A loop can only be an argument, as in union(for i in range(3): ...)", t.range);
        }
        if (RESERVED.has(t.text)) {
          throw new ParseError(`"${t.text}" can't be used here`, t.range);
        }
        if (this.isOp("(") || (t.text === "field" && this.isOp("{"))) {
          const args = this.isOp("(") ? this.args() : [];
          if (t.text === "field" && this.isOp("{")) {
            const body = this.block();
            args.unshift({ name: undefined, value: body, range: body.range });
          }
          return { kind: "call", callee: t.text, calleeRange: t.range, self: undefined, args, range: span(t.range, this.last()) };
        }
        return { kind: "var", name: t.text, range: t.range };
      case "op":
        if (t.text === "(") {
          const inner = this.expr(0);
          const close = this.expectOp(")", "to close the parenthesis");
          return { ...inner, range: span(t.range, close.range) };
        }
        if (t.text === "[") {
          const items: Expr[] = [];
          while (!this.isOp("]")) {
            items.push(this.expr(0));
            if (!this.takeOp(",")) {
              break;
            }
          }
          const close = this.expectOp("]", "to close the list");
          return { kind: "list", items, range: span(t.range, close.range) };
        }
    }
    throw new ParseError(t.kind === "eof" ? "The scene ends in the middle of an expression" : `Unexpected "${t.text}"`, t.range);
  }

  private postfix(base: Expr): Expr {
    while (this.takeOp(".")) {
      const name = this.next();
      if (name.kind !== "ident") {
        throw new ParseError("Expected a name after the dot", name.range);
      }
      if (this.isOp("(")) {
        const args = this.args();
        base = { kind: "call", callee: name.text, calleeRange: name.range, self: base, args, range: span(base.range, this.last()) };
      } else {
        base = { kind: "member", base, name: name.text, nameRange: name.range, range: span(base.range, name.range) };
      }
    }
    return base;
  }

  private args(): Arg[] {
    this.expectOp("(", "before the arguments");
    const out: Arg[] = [];
    while (!this.isOp(")")) {
      let name: Token | undefined;
      if (this.peek().kind === "ident" && this.isOp(":", 1)) {
        name = this.next();
        this.next();
      }
      const value = this.isWord("for") ? this.loop() : this.expr(0);
      out.push({ name: name?.text, value, range: name !== undefined ? span(name.range, value.range) : value.range });
      if (!this.takeOp(",")) {
        break;
      }
    }
    this.expectOp(")", "to close the argument list");
    return out;
  }

  private loop(): Expr {
    const start = this.next();
    const name = this.name("the loop's name after for");
    const word = this.next();
    if (word.kind !== "ident" || word.text !== "in") {
      throw new ParseError('Expected "in" after the loop\'s name', word.range);
    }
    const over = this.expr(0);
    this.expectOp(":", "before the loop's body");
    const body = this.isWord("for") ? this.loop() : this.expr(0);
    return { kind: "for", name: name.text, nameRange: name.range, over, body, range: span(start.range, body.range) };
  }
}

/** Parses a text that's nothing but an expression; undefined after reporting an error. */
export function parseExpression(file: SourceFile, error: (message: string, range: Range) => void): Expr | undefined {
  let failed = false;
  const report = (message: string, range: Range) => {
    failed = true;
    error(message, range);
  };
  const e = new Parser(lex(file, report), report).whole();
  return failed ? undefined : e;
}

/** The texts between the commas of "a, [b, c], d"; undefined when it can't be read. */
export function listItems(source: string): string[] | undefined {
  const file = { path: "", source: `[${source}]` };
  const list = parseExpression(file, () => {});
  return list?.kind === "list" ? list.items.map(({ range }) => file.source.slice(range.start, range.end)) : undefined;
}

/** Parses a scene. Statements with syntax errors are reported and left out. */
export function parseScene(file: SourceFile, error: (message: string, range: Range) => void): Statement[] {
  return new Parser(lex(file, error), error).scene();
}
