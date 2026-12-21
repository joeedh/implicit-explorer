import { canCoerceWire } from "../graph/sockets.js";
import { isField, usesParam, wireOf } from "./fields.js";
import { suggest, type Range } from "./messages.js";
import { functionOf, signature, type Callable, type ParamSpec, type ParamType } from "./names.js";
import { describe, num, paramOf, vec, type GroupParam, type Held, type NodeCall, type Value, type Vec, type WireValue } from "./values.js";

/** An evaluated argument. */
export interface Bound {
  name: string | undefined;
  value: Value;
  /** The value's place in the text. */
  range: Range;
  /** The same, with the name before it. */
  whole: Range;
}

export type Report = (message: string, range: Range, warning?: boolean) => void;

const WANTS: Record<ParamType, string> = {
  float: "a number",
  vec3: "a vector, such as [0, 1, 0]",
  color: "a color, such as #c87f4a or [0.8, 0.5, 0.3]",
  sdf: "a shape",
  surface: "a surface",
  int: "a whole number",
  bool: "true or false",
  choice: "a choice",
  text: "text",
  material: "a material",
};

/** A choice's value, matched without regard to case, spaces or underscores; undefined if there's none. */
export function pickChoice(choices: Readonly<Record<string, number>>, text: string): number | undefined {
  const plain = (s: string) => s.replace(/[\s_-]/g, "").toLowerCase();
  const key = Object.keys(choices).find((k) => plain(k) === plain(text));
  return key === undefined ? undefined : choices[key];
}

export function choiceList(choices: Readonly<Record<string, number>>): string {
  return Object.keys(choices).map((k) => `"${k}"`).join(", ");
}

/** A Combine XYZ node holding a constant, for an input that ignores stored values. */
export function heldVector(v: Vec, range: Range): WireValue {
  const args: NodeCall["args"] = new Map([["x", v[0]], ["y", v[1]], ["z", v[2]]]);
  return { kind: "wire", type: "vec3", call: { fn: functionOf("VecCompose"), args, range }, out: "vector" };
}

/** What stands for a parameter without a default, to try a setting with. */
function standIn(p: GroupParam, range: Range): Value | undefined {
  switch (p.type) {
    case "float":
      return num(1);
    case "vec3":
    case "color":
      return vec([1, 1, 1]);
    case "material":
      return { kind: "material", name: "", surface: undefined, range };
    default:
      return undefined;
  }
}

/** Lets a group's parameter fill a node's setting, when a value of its type fits. */
function fill(fn: Callable, p: ParamSpec, arg: Bound, param: GroupParam, report: Report): Held | undefined {
  if (!isOwnSetting(fn)) {
    return void report(`${p.key} is a setting inside ${fn.name}, so another group's parameter can't be passed on to it. Make one of the two an fn`, arg.range);
  }
  const value = param.value ?? standIn(param, arg.range);
  if (value?.kind === "error") {
    return undefined;
  }
  const quiet: Report = (m, r, warning) => void (param.value === undefined && warning === true ? undefined : report(m, r, warning));
  if (value === undefined || convert(fn, p, { ...arg, value }, new Set(), quiet) === undefined) {
    return undefined;
  }
  const use = { kind: "setting" as const, param, fn, spec: p };
  param.uses.push(use);
  return use;
}

/** Whether fn's settings are a node's own, and not those of nodes inside a group. */
function isOwnSetting(fn: Callable): boolean {
  return (fn as { kind?: string }).kind !== "group";
}

/** Turns one argument into what its node holds or links. Reports why it can't, and returns undefined then. */
export function convert(fn: Callable, p: ParamSpec, arg: Bound, given: ReadonlySet<string>, report: Report): Held | undefined {
  let v = arg.value;
  const wrong = (hint = "") => {
    report(`${fn.name}'s ${p.key} takes ${WANTS[p.type]}, not ${describe(arg.value)}${hint}`, arg.range);
    return undefined;
  };

  if (v.kind === "error") {
    return undefined;
  }
  if (v.kind === "outputs") {
    const names = v.call.fn.outputs.map((o) => `.${o.key}`).join(" or ");
    return wrong(`. Pick one with ${names}`);
  }
  const param = paramOf(v);
  if (param !== undefined && !p.isInput) {
    return fill(fn, p, arg, param, report);
  }
  if (!p.isInput && isField(v)) {
    if (usesParam(v)) {
      report(`${fn.name}'s ${p.key} is a setting, which can take a group's parameter but not math on one. Use fn instead of group, or pass in the finished value`, arg.range);
      return undefined;
    }
    return wrong(p.type === "material" ? "" : ". It's a setting of the node, so it can't change over space");
  }
  if (v.kind === "field") {
    const wire = wireOf(v);
    if (wire === undefined) {
      return wrong();
    }
    v = wire;
  }
  if (v.kind === "wire") {
    return p.isInput && canCoerceWire(v.type, p.type) ? v : wrong();
  }

  switch (p.type) {
    case "float":
    case "int":
      if (v.kind !== "num") {
        return wrong();
      }
      if (p.type === "int" && !Number.isInteger(v.value)) {
        return wrong(` with a fraction (${v.value})`);
      }
      if (p.range !== undefined && (v.value < p.range[0] || v.value > p.range[1])) {
        report(`${fn.name}'s ${p.key} should be from ${p.range[0]} to ${p.range[1]}`, arg.range, true);
      }
      return v.value;
    case "vec3":
    case "color": {
      let three: Vec;
      if (v.kind === "vec" && v.value.length === 3) {
        three = v.value;
      } else if (v.kind === "num" && p.splat) {
        three = [v.value, v.value, v.value];
      } else {
        const other = v.kind === "num" && arg.name === undefined ? fn.params.find((q) => q.type === "float" && !given.has(q.key)) : undefined;
        return wrong(other !== undefined ? `. Did you mean ${other.key}: ...?` : "");
      }
      return p.linkOnly ? heldVector(three, arg.range) : three;
    }
    case "bool":
      return v.kind === "bool" ? v.value : wrong();
    case "text":
      return v.kind === "str" ? v.value : wrong();
    case "choice": {
      if (v.kind !== "str") {
        return wrong(`. It's one of ${choiceList(p.choices)}`);
      }
      const picked = pickChoice(p.choices, v.value);
      if (picked === undefined) {
        report(`${fn.name}'s ${p.key} has no "${v.value}". It's one of ${choiceList(p.choices)}`, arg.range);
      }
      return picked;
    }
    case "material":
      return v.kind === "material" ? v : wrong();
    default:
      return wrong();
  }
}

/** One argument of a node on its own, for the functions that stand in front of one. */
export function convertFor(typeName: string, key: string, name: string, arg: Bound, report: Report): Held | undefined {
  const fn = functionOf(typeName);
  return convert({ ...fn, name }, fn.params.find((p) => p.key === key)!, arg, new Set(), report);
}

/** Checks an argument of a group against the settings inside it that it fills. */
function fitsUses(fn: Callable, p: GroupParam, arg: Bound, report: Report): boolean {
  if (p.uses.length === 0) {
    return true;
  }
  if (isField(arg.value)) {
    const why = usesParam(arg.value) ? "another group's parameter can't be passed on to it. Make one of the two an fn" : "it can't change over space";
    report(`${p.key} is a setting inside ${fn.name}, so ${why}`, arg.range);
    return false;
  }
  return p.uses.every((u) => convert(u.fn, u.spec, arg, new Set(), report) !== undefined);
}

/** Makes the call to a node or group from its arguments, or reports what's wrong and returns undefined. */
export function bindCall(fn: NodeCall["fn"], args: readonly Bound[], range: Range, nameRange: Range, report: Report): NodeCall | undefined {
  const byKey = new Map<ParamSpec, Bound>();
  let ok = true;
  const fail = (message: string, at: Range) => {
    report(message, at);
    ok = false;
  };

  const named = new Set(args.map((a) => a.name));
  const positional = fn.params.filter((p) => !named.has(p.key));
  for (const arg of args) {
    const p = arg.name === undefined ? positional.shift() : fn.params.find((q) => q.key === arg.name);
    if (p === undefined) {
      const keys = fn.params.map((q) => q.key);
      const byTitle = fn.params.find((q) => q.uiName.toLowerCase().replaceAll(" ", "") === arg.name?.toLowerCase());
      const hint = byTitle !== undefined ? `. Did you mean "${byTitle.key}"?` : suggest(arg.name ?? "", keys);
      fail(arg.name === undefined ? `Too many arguments: ${signature(fn)}` : `${fn.name} has no argument "${arg.name}"${hint || `: ${signature(fn)}`}`, arg.whole);
    } else if (byKey.has(p)) {
      fail(`${p.key} is given twice`, arg.whole);
    } else {
      byKey.set(p, arg);
    }
  }

  const given = new Set([...byKey.keys()].map((p) => p.key));
  for (const p of fn.params) {
    if (p.required && !byKey.has(p) && ok) {
      fail(`${fn.name} needs ${WANTS[p.type]} for ${p.key}: ${signature(fn)}`, nameRange);
    }
  }

  const held: NodeCall["args"] = new Map();
  const isGroup = fn.kind === "group";
  for (const [p, arg] of byKey) {
    const before = arg.value.kind === "error";
    const check: Report = (m, r, warning) => {
      report(m, r, warning);
      ok &&= warning === true;
    };
    const v = convert(fn, p, arg, given, check);
    if (isGroup && v !== undefined) {
      fitsUses(fn, p as GroupParam, arg, check);
    }
    ok &&= !before;
    if (v !== undefined) {
      held.set(p.key, v);
    }
  }
  if (!ok) {
    return undefined;
  }
  return isGroup ? { fn, args: held, given: new Map([...byKey].map(([p, a]) => [p.key, a.value])), range } : { fn, args: held, range };
}
