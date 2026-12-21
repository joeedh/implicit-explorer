import type { Expr, Let } from "./ast.js";
import { bindCall, type Bound } from "./bind.js";
import { constantBinary, constantCall, constantUnary, constantVector, CONSTANT_FUNCTIONS, hexColor } from "./constants.js";
import { fieldBinary, fieldCall, fieldSwizzle, fieldUnary, isField, shapeAt } from "./fields.js";
import { sameRange, suggest, type Range, type SceneMessage } from "./messages.js";
import { nodeFunctions } from "./names.js";
import { lookup, named, namesIn, type Entry, type FnValue, type Scope } from "./scope.js";
import { combine, SPECIAL_FUNCTIONS } from "./special.js";
import { describe, ERROR, num, resultOf, vec, type Value } from "./values.js";

const COMPONENTS: Record<string, number> = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3 };
export const VECTOR_CALLS: Record<string, number> = { vec2: 2, vec3: 3, vec4: 4 };
const SHAPE_OPS: Record<string, string> = { "+": "ImpUnion", "-": "ImpSubtract", "&": "ImpIntersect" };

/** The most loop steps and fn calls in one scene, to stop a mistake from running forever. */
export const MAX_STEPS = 100_000;

export class TooLong extends Error {}

/** Marks a constant that was worked out from named ones, so that math on it gets an input for it too. */
function workedOut(v: Value, from: readonly Value[]): Value {
  const isNamed = (x: Value): boolean => ((x.kind === "num" || x.kind === "vec") && x.name !== undefined) || (x.kind === "list" && x.items.some(isNamed));
  return (v.kind === "num" || v.kind === "vec") && v.name === undefined && from.some(isNamed) ? { ...v, name: "" } : v;
}

/** Works out the values of expressions. Evaluator runs the statements they're in. */
export class Expressions {
  protected level = 0;
  private steps = 0;
  protected readonly calls: { name: string; range: Range }[] = [];
  /** What gets a warning when it's never used, once everything has run. */
  protected readonly watched: Entry[] = [];
  /** Whether what's evaluated is the scene itself, and not an import. */
  protected isMain = true;

  constructor(protected readonly messages: SceneMessage[]) {}

  protected readonly report = (message: string, range: Range | undefined, warning = false): undefined => {
    const trace = [...this.calls].reverse();
    const same = (m: SceneMessage) => m.message === message && sameRange(m.range, range);
    // the same mistake in an fn that's called often, or in a loop, is one message
    if (!this.messages.some(same)) {
      this.messages.push({ message, range, warning, trace });
    }
    return undefined;
  };

  protected fail(message: string, range: Range): Value {
    this.report(message, range);
    return ERROR;
  }

  /** Warns later if this name is never used. What an import doesn't use is no concern of the scene's. */
  protected watch(e: Entry) {
    if (this.isMain) {
      this.watched.push(e);
    }
  }

  protected define(scope: Scope, name: string, value: Entry["value"], range: Range, level = this.level): Entry {
    for (let e = scope; e !== undefined; e = e.parent) {
      if (e.name === name && (e.level === level || e.level < 0)) {
        this.report(e.level < 0 ? `"${name}" is a name of the language` : `"${name}" is already defined`, range);
        break;
      }
    }
    return { name, value: named(value, name), range, level, parent: scope, used: false };
  }

  private step() {
    if (++this.steps > MAX_STEPS) {
      throw new TooLong();
    }
  }

  protected lets(lets: readonly Let[], scope: Scope): Scope {
    for (const l of lets) {
      scope = this.define(scope, l.name, this.eval(l.value, scope), l.nameRange);
      this.watch(scope);
    }
    return scope;
  }

  private block(lets: readonly Let[], result: Expr, scope: Scope): Value {
    const outer = this.level;
    this.level++;
    const v = this.eval(result, this.lets(lets, scope));
    this.level = outer;
    return v;
  }

  protected eval(e: Expr, scope: Scope): Value {
    switch (e.kind) {
      case "num":
        return Number.isFinite(e.value) ? num(e.value) : this.fail("This number is too large", e.range);
      case "bool":
        return { kind: "bool", value: e.value };
      case "str":
        return { kind: "str", value: e.value };
      case "color": {
        const value = hexColor(e.hex);
        return value.every(Number.isFinite) && e.hex.length === 7 ? { kind: "vec", value } : ERROR;
      }
      case "var": {
        const entry = lookup(scope, e.name, false);
        if (entry !== undefined) {
          return entry.value as Value;
        }
        const isFn = lookup(scope, e.name, true) !== undefined || nodeFunctions().has(e.name) || SPECIAL_FUNCTIONS.has(e.name) || CONSTANT_FUNCTIONS.has(e.name);
        return this.fail(isFn ? `"${e.name}" is a function; call it with parentheses` : `Unknown name "${e.name}"${suggest(e.name, namesIn(scope, false))}`, e.range);
      }
      case "list":
        return this.list(e.items.map((i) => ({ value: this.eval(i, scope), range: i.range })), e.range);
      case "unary": {
        const a = this.eval(e.arg, scope);
        if (a.kind === "error") {
          return ERROR;
        }
        return this.checked(isField(a) ? fieldUnary(e.op, a, e.range) : constantUnary(e.op, a), e.range, [a]);
      }
      case "binary":
        return this.binary(e.op, this.eval(e.left, scope), this.eval(e.right, scope), e.range);
      case "member":
        return this.member(this.eval(e.base, scope), e.name, e.nameRange);
      case "block":
        return this.block(e.lets, e.result, scope);
      case "for":
        return this.fail("A loop can only be an argument, as in union(for i in range(3): ...)", e.range);
      case "call":
        return this.call(e, scope);
    }
  }

  /** The result of math on some values, reported when it's an error. */
  private checked(r: Value | string, range: Range, from: readonly Value[]): Value {
    return typeof r === "string" ? this.fail(r, range) : workedOut(r, from);
  }

  private binary(op: string, a: Value, b: Value, range: Range): Value {
    if (a.kind === "error" || b.kind === "error") {
      return ERROR;
    }
    if (a.kind === "wire" && b.kind === "wire" && a.type === "sdf" && b.type === "sdf") {
      const type = SHAPE_OPS[op];
      return type !== undefined ? combine(type, a, b, range) : this.fail(`"${op}" can't combine two shapes; use +, - or &`, range);
    }
    const numeric = (v: Value) => isField(v) || v.kind === "num" || v.kind === "vec" || v.kind === "bool";
    const field = op !== "&" && (isField(a) || isField(b)) && numeric(a) && numeric(b);
    return this.checked(field ? fieldBinary(op, a, b, range) : constantBinary(op, a, b), range, [a, b]);
  }

  private member(base: Value, name: string, range: Range): Value {
    if (base.kind === "error") {
      return ERROR;
    }
    if (base.kind === "outputs") {
      const o = base.call.fn.outputs.find((x) => x.key === name);
      if (o !== undefined) {
        return { kind: "wire", type: o.type, call: base.call, out: o.key };
      }
      const all = base.call.fn.outputs.map((x) => x.key);
      return this.fail(`${base.call.fn.name} has no output "${name}". It has ${all.join(" and ")}`, range);
    }
    if (/^(?:[xyzw]{1,4}|[rgba]{1,4})$/.test(name)) {
      if (isField(base)) {
        return this.checked(fieldSwizzle(base, name, range), range, [base]);
      }
      const picked = base.kind === "vec" ? [...name].map((c) => base.value[COMPONENTS[c]]) : [undefined];
      if (picked.every((x) => x !== undefined)) {
        return workedOut(picked.length === 1 ? num(picked[0]) : vec(picked), [base]);
      }
    }
    const method = nodeFunctions().has(name) || SPECIAL_FUNCTIONS.has(name);
    return this.fail(`There's no ".${name}" on ${describe(base)}${method ? `. To call ${name}, add parentheses` : ""}`, range);
  }

  private list(items: { value: Value; range: Range }[], range: Range): Value {
    const values = items.map((i) => i.value);
    if (values.some((v) => v.kind === "error")) {
      return ERROR;
    }
    const isNumber = (v: Value) => v.kind === "num" || (v.kind === "field" ? v.type.kind === "num" && v.type.size === 1 : v.kind === "wire" && v.type === "float");
    if (values.length < 2 || values.length > 4 || !values.every(isNumber)) {
      return { kind: "list", items: values };
    }
    if (values.every((v) => v.kind === "num")) {
      return workedOut(vec(values.map((v) => v.value)), values);
    }
    return this.checked(fieldCall(`vec${values.length}`, values, range), range, values);
  }

  /** The arguments of a call, with loops unrolled in place. */
  private args(e: Extract<Expr, { kind: "call" }>, scope: Scope): Bound[] {
    const self = e.self;
    const out: Bound[] = self !== undefined ? [{ name: undefined, value: this.eval(self, scope), range: self.range, whole: self.range }] : [];
    for (const a of e.args) {
      if (a.value.kind === "for") {
        if (a.name !== undefined) {
          this.report("A loop gives several arguments, so it can't have a name", a.range);
        }
        this.loop(a.value, scope, out);
      } else {
        out.push({ name: a.name, value: this.eval(a.value, scope), range: a.value.range, whole: a.range });
      }
    }
    return out;
  }

  private loop(e: Extract<Expr, { kind: "for" }>, scope: Scope, out: Bound[]) {
    const over = this.eval(e.over, scope);
    const items = over.kind === "list" ? over.items : over.kind === "vec" ? over.value.map(num) : undefined;
    if (items === undefined) {
      if (over.kind !== "error") {
        this.report(`A loop goes over range(...) or a list known while compiling, not ${describe(over)}`, e.over.range);
      }
      // stands for what the loop would have given, so its absence isn't reported too
      out.push({ name: undefined, value: ERROR, range: e.range, whole: e.range });
      return;
    }
    this.level++;
    for (const item of items) {
      this.step();
      const inner = this.define(scope, e.name, item, e.nameRange);
      if (e.body.kind === "for") {
        this.loop(e.body, inner, out);
      } else {
        out.push({ name: undefined, value: this.eval(e.body, inner), range: e.body.range, whole: e.body.range });
      }
    }
    this.level--;
  }

  private call(e: Extract<Expr, { kind: "call" }>, scope: Scope): Value {
    const name = e.callee;
    const fn = lookup(scope, name, true);
    const args = this.args(e, scope);

    if (fn?.value.kind === "group") {
      const call = fn.value.failed ? undefined : bindCall(fn.value, args, e.range, e.calleeRange, this.report);
      return call !== undefined ? resultOf(call) : ERROR;
    }
    if (fn !== undefined) {
      return this.callFn(fn.value as FnValue, args, e.range, e.calleeRange);
    }
    const special = SPECIAL_FUNCTIONS.get(name);
    if (special !== undefined) {
      return workedOut(special.run(args, e.range, this.report), args.map((a) => a.value));
    }
    const node = nodeFunctions().get(name);
    if (node !== undefined) {
      const call = bindCall(node, args, e.range, e.calleeRange, this.report);
      return call !== undefined ? resultOf(call) : ERROR;
    }
    if (CONSTANT_FUNCTIONS.has(name) || VECTOR_CALLS[name] !== undefined || name === "any" || name === "all") {
      const named = args.find((a) => a.name !== undefined);
      if (named !== undefined) {
        return this.fail(`${name}'s arguments have no names`, named.whole);
      }
      const values = args.map((a) => a.value);
      if (values.some((v) => v.kind === "error")) {
        return ERROR;
      }
      const size = VECTOR_CALLS[name];
      const constant = !values.some(isField) && (size !== undefined || CONSTANT_FUNCTIONS.has(name));
      const r = !constant ? fieldCall(name, values, e.range) : size !== undefined ? constantVector(size, values) : constantCall(name, values);
      return this.checked(r, e.range, values);
    }
    const value = lookup(scope, name, false)?.value;
    if (value?.kind === "error") {
      return ERROR;
    }
    if (value?.kind === "wire" && value.type === "sdf") {
      const at = args.map((a) => a.value);
      return at.some((v) => v.kind === "error") ? ERROR : this.checked(shapeAt(value, at, e.range), e.range, at);
    }
    const known = [...namesIn(scope, true), ...nodeFunctions().keys(), ...SPECIAL_FUNCTIONS.keys(), ...CONSTANT_FUNCTIONS.keys()];
    const what = namesIn(scope, false).includes(name) ? `"${name}" isn't a function` : `Unknown function "${name}"${suggest(name, known)}`;
    return this.fail(what, e.calleeRange);
  }

  private callFn(fn: FnValue, args: readonly Bound[], range: Range, nameRange: Range): Value {
    this.step();
    const { name, params, body } = fn.decl;
    const usage = `${name}(${params.map((p) => (p.value !== undefined ? `${p.name}?` : p.name)).join(", ")})`;
    const given = new Map<string, Value>();
    const named = new Set(args.map((a) => a.name));
    const positional = params.filter((p) => !named.has(p.name));
    let ok = true;
    for (const a of args) {
      const p = a.name === undefined ? positional.shift() : params.find((q) => q.name === a.name);
      if (p === undefined || given.has(p.name)) {
        ok = false;
        this.report(
          p !== undefined ? `${p.name} is given twice` : a.name === undefined ? `Too many arguments: ${usage}` : `${name} has no argument "${a.name}": ${usage}`,
          a.whole
        );
      } else {
        given.set(p.name, a.value);
      }
    }

    const outer = this.level;
    this.level++;
    this.calls.push({ name, range });
    let scope: Scope = fn.scope;
    for (const p of params) {
      const v = given.get(p.name) ?? (p.value !== undefined ? this.eval(p.value, scope) : undefined);
      if (v === undefined) {
        ok = false;
        this.calls.pop();
        this.report(`${name} needs a value for ${p.name}: ${usage}`, nameRange);
        this.calls.push({ name, range });
      }
      scope = this.define(scope, p.name, v ?? ERROR, p.nameRange);
    }
    // with a wrong call the body would only add messages about its consequences
    const result = ok ? this.eval(body, scope) : ERROR;
    this.calls.pop();
    this.level = outer;
    return result;
  }
}
