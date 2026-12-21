import { GraphFamily } from "../core/document/families.js";
import type { Statement } from "./ast.js";
import { CONSTANT_FUNCTIONS } from "./constants.js";
import { Expressions, MAX_STEPS, TooLong, VECTOR_CALLS } from "./expressions.js";
import { groupParam, groupResult, outputSpec, paramsFunction, resultKey } from "./groups.js";
import { hasErrors, suggest, type Range, type SceneMessage, type SourceFile } from "./messages.js";
import { nodeFunctions, titleOf, type OutputSpec } from "./names.js";
import { parseExpression, parseScene } from "./parser.js";
import { namesIn, type Entry, type Scope } from "./scope.js";
import { SPECIAL_FUNCTIONS } from "./special.js";
import { storedGroup, type StoredFile } from "./use.js";
import { describe, ERROR, num, pointValues, type GroupFunction, type GroupParam, type MaterialValue, type Value, type WireValue } from "./values.js";

export interface SettingPart {
  name: string;
  nameRange: Range;
  value: Value;
  range: Range;
}

/** What running a scene gives, before any node is made. */
export interface SceneParts {
  /** Its own, whether they're used or not. Those of an import are only found through what uses them. */
  materials: MaterialValue[];
  settings: SettingPart[];
  /** The names of its groups, also of those it uses from files. */
  groups: Set<string>;
  /** Undefined when it's missing or failed, which is reported. */
  shape: WireValue | undefined;
}

/** How a scene is run, apart from its text. */
export interface EvalOptions {
  /** Finds a scene that another one imports; undefined when it can't be read. Without it, no import is found. */
  load?: (path: string, from: SourceFile) => SourceFile | undefined;
  /** The same for a file of the app's, for `use`. */
  loadDocument?: (path: string, from: SourceFile) => StoredFile | undefined;
  /** Values for lets of the scene itself, in place of what it gives them. */
  set?: ReadonlyMap<string, string>;
  /** Draws this shape instead of the scene's out. It can use all of the scene's names. */
  only?: string;
}

/** Runs the statements of a scene and of the files it imports. */
export class Evaluator extends Expressions {
  /** The names each imported file defines, by path. Undefined while the file is being read. */
  private readonly modules = new Map<string, Scope>();
  private readonly overridden = new Set<string>();

  constructor(
    messages: SceneMessage[],
    private readonly options: EvalOptions
  ) {
    super(messages);
  }

  run(file: SourceFile): SceneParts {
    const parts: SceneParts = { materials: [], settings: [], groups: new Set(), shape: undefined };
    try {
      this.modules.set(file.path, undefined);
      const scope = this.statements(parseScene(file, this.report), parts);
      this.only(scope, parts);
      this.finish(parts);
    } catch (e) {
      if (!(e instanceof TooLong)) {
        throw e;
      }
      this.report(`The scene takes more than ${MAX_STEPS} loop steps and fn calls`, undefined);
    }
    return parts;
  }

  /** Runs the statements of one file, and returns the names it defines. */
  private statements(statements: readonly Statement[], parts: SceneParts): Scope {
    let scope: Scope;
    for (const [name, value] of pointValues()) {
      scope = { name, value, range: undefined, level: -1, parent: scope, used: true };
    }
    scope = { name: "pi", value: num(Math.PI), range: undefined, level: -1, parent: scope, used: true };

    let out: Range | undefined;
    for (const s of statements) {
      switch (s.kind) {
        case "let":
          scope = this.define(scope, s.name, this.override(s.name, scope) ?? this.eval(s.value, scope), s.nameRange);
          this.watch(scope);
          break;
        case "material": {
          const surface = this.surface(this.eval(s.value, scope), s.value.range);
          const value: MaterialValue = { kind: "material", name: s.title ?? titleOf(s.name), surface, range: s.nameRange };
          parts.materials.push(value);
          scope = this.define(scope, s.name, value, s.nameRange);
          break;
        }
        case "failed":
          scope = { name: s.name, value: ERROR, range: s.nameRange, level: this.level, parent: scope, used: true };
          break;
        case "fn": {
          this.checkFunctionName(s.name, s.nameRange);
          scope = this.define(scope, s.name, { kind: "fn", decl: s, scope }, s.nameRange);
          this.watch(scope);
          break;
        }
        case "group":
          this.checkFunctionName(s.name, s.nameRange);
          parts.groups.add(s.name);
          scope = this.define(scope, s.name, this.group(s, scope), s.nameRange);
          this.watch(scope);
          break;
        case "import":
          scope = this.import(s, scope);
          break;
        case "use":
          scope = this.use(s, scope);
          s.groups.forEach((g) => parts.groups.add(g.name));
          break;
        case "render":
          for (const l of s.settings) {
            parts.settings.push({ name: l.name, nameRange: l.nameRange, value: this.eval(l.value, scope), range: l.value.range });
          }
          break;
        case "out": {
          const v = this.eval(s.value, scope);
          if (out !== undefined) {
            this.report("A scene has one out; join shapes with + or union", s.range);
          } else if (v.kind === "wire" && v.type === "sdf") {
            parts.shape = v;
          } else if (v.kind !== "error") {
            this.report(`out takes a shape, not ${describe(v)}`, s.value.range);
          }
          out = s.range;
          break;
        }
      }
    }
    return scope;
  }

  /** The value that the options give a let of the scene, if they do. */
  private override(name: string, scope: Scope): Value | undefined {
    const source = this.isMain ? this.options.set?.get(name) : undefined;
    if (source === undefined) {
      return undefined;
    }
    this.overridden.add(name);
    const e = parseExpression({ path: `--set ${name}`, source }, this.report);
    return e !== undefined ? this.eval(e, scope) : ERROR;
  }

  /** Puts the shape that the options ask for in the place of the scene's. */
  private only(scope: Scope, parts: SceneParts) {
    for (const name of this.options.set?.keys() ?? []) {
      if (!this.overridden.has(name)) {
        this.report(`The scene has no let named "${name}" to set${suggest(name, namesIn(scope, false))}`, undefined);
      }
    }
    const { only } = this.options;
    if (only === undefined) {
      return;
    }
    const e = parseExpression({ path: "--only", source: only }, this.report);
    const v = e !== undefined ? this.eval(e, scope) : ERROR;
    parts.shape = v.kind === "wire" && v.type === "sdf" ? v : undefined;
    if (v.kind !== "error" && parts.shape === undefined) {
      this.report(`--only draws a shape, not ${describe(v)}`, e!.range);
    }
  }

  /** Messages about the scene as a whole. */
  private finish(parts: SceneParts) {
    // after an error these would mostly be consequences of it
    if (hasErrors(this.messages)) {
      return;
    }
    if (parts.shape === undefined) {
      this.report('The scene draws nothing. End it with "out" and a shape', undefined);
    }
    // with only a part of the scene in use, it's no mistake that the rest isn't
    for (const e of this.options.only === undefined ? this.watched.filter((x) => !x.used) : []) {
      const why = e.value.kind === "fn" ? "never called, so its body wasn't checked" : e.value.kind === "group" ? "never called" : "never used";
      this.report(`${e.name} is ${why}`, e.range, true);
    }
  }

  private checkFunctionName(name: string, range: Range) {
    if (nodeFunctions().has(name) || SPECIAL_FUNCTIONS.has(name) || CONSTANT_FUNCTIONS.has(name) || VECTOR_CALLS[name] !== undefined) {
      this.report(`"${name}" is already a function of the language`, range);
    }
  }

  /** The names defined in another file. */
  private module(s: Extract<Statement, { kind: "import" }>): Scope {
    if (s.path.endsWith(".implicit")) {
      return this.report("import reads other scenes. For a group in a file of the app's, write use instead of import", s.pathRange);
    }
    const file = this.options.load?.(s.path, s.range.file);
    if (file === undefined) {
      return this.report(`Can't read "${s.path}"`, s.pathRange);
    }
    if (this.modules.has(file.path)) {
      const have = this.modules.get(file.path);
      return have ?? this.report("This import goes in a circle", s.pathRange);
    }
    this.modules.set(file.path, undefined);
    const { isMain, level } = this;
    this.isMain = false;
    this.level = 0;
    const scope = this.statements(parseScene(file, this.report), { materials: [], settings: [], groups: new Set(), shape: undefined });
    this.isMain = isMain;
    this.level = level;
    this.modules.set(file.path, scope);
    return scope;
  }

  private import(s: Extract<Statement, { kind: "import" }>, scope: Scope): Scope {
    const from = this.module(s);
    const own: Entry[] = [];
    for (let e = from; e !== undefined; e = e.parent) {
      if (e.level === 0) {
        own.push(e);
      }
    }
    for (const { name, range } of s.names) {
      const found = own.filter((e) => e.name === name);
      if (found.length === 0) {
        if (from !== undefined) {
          this.report(`${s.path} doesn't define "${name}"${suggest(name, own.map((e) => e.name))}`, range);
        }
        scope = { name, value: ERROR, range, level: this.level, parent: scope, used: true };
        continue;
      }
      // a value and a function can share a name, but one of each is the most a file can have
      const before = scope;
      for (const e of found) {
        const entry = this.define(before, name, e.value, range);
        scope = { ...entry, parent: scope };
        this.watch(scope);
      }
    }
    return scope;
  }

  /** Names groups in a file that the app saved. */
  private use(s: Extract<Statement, { kind: "use" }>, scope: Scope): Scope {
    let file: StoredFile | undefined;
    if (s.path.endsWith(".scene")) {
      this.report("use reads files saved by the app. For another scene, write import instead of use", s.pathRange);
    } else {
      file = this.options.loadDocument?.(s.path, s.range.file) ?? this.report(`Can't read "${s.path}"`, s.pathRange);
    }
    for (const { ref, refRange, name, nameRange } of s.groups) {
      const entry = file?.document.groups.find(ref);
      if (entry === undefined) {
        const refs = file?.document.groups.entries.map((g) => `"${g.ref}"`) ?? [];
        if (file !== undefined) {
          this.report(`${s.path} has no group "${ref}". ${refs.length > 0 ? `It has ${refs.join(", ")}` : "It has no groups"}`, refRange);
        }
        scope = { name, value: ERROR, range: nameRange, level: this.level, parent: scope, used: true };
        continue;
      }
      this.checkFunctionName(name, nameRange);
      scope = this.define(scope, name, storedGroup(file!, entry, name, nameRange), nameRange);
      this.watch(scope);
    }
    return scope;
  }

  private group(s: Extract<Statement, { kind: "group" }>, scope: Scope): GroupFunction {
    const family = s.shader ? GraphFamily.SHADER : GraphFamily.IMPLICIT;
    const errors = () => this.messages.filter((m) => !m.warning).length;
    const before = errors();
    const params: GroupParam[] = [];
    for (const p of s.params) {
      const param = groupParam(s.name, family, p, p.value !== undefined ? this.eval(p.value, scope) : undefined, this.report);
      if (param !== undefined) {
        params.push(param);
      }
    }

    const results = new Map<string, WireValue>();
    const outputs: OutputSpec[] = [];
    if (errors() === before) {
      const source = { fn: paramsFunction(s.name, params), args: new Map(), range: undefined };
      const outer = this.level;
      this.level++;
      let inner = scope;
      for (const [i, param] of params.entries()) {
        const value: Value = param.isInput ? { kind: "wire", type: param.type as WireValue["type"], call: source, out: param.key } : { kind: "param", param };
        inner = this.define(inner, param.key, value, s.params[i].nameRange);
        this.watch(inner);
      }
      inner = this.lets(s.lets, inner);
      const parts = Array.isArray(s.result) ? s.result : [{ name: undefined, nameRange: undefined, value: s.result }];
      for (const part of parts) {
        const wire = groupResult(family, this.eval(part.value, inner), part.value.range, this.report);
        if (wire === undefined) {
          continue;
        }
        const key = part.name ?? resultKey(wire.type);
        if (results.has(key)) {
          this.report(`There are two results named "${key}"`, part.nameRange);
        }
        results.set(key, wire);
        outputs.push(outputSpec(key, wire.type, s.doc, s.name));
      }
      this.level = outer;
    }
    return { kind: "group", name: s.name, description: s.doc ?? "", family, params, outputs, results, range: s.nameRange, failed: errors() > before };
  }

  private surface(v: Value, range: Range): WireValue | undefined {
    if (v.kind === "wire" && v.type === "surface") {
      return v;
    }
    return v.kind === "error" ? undefined : this.report(`A material needs a surface, such as principled(...), not ${describe(v)}`, range);
  }
}
