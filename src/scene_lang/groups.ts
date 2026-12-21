import { GraphFamily } from "../core/document/families.js";
import type { WireType } from "../graph/sockets.js";
import type { Param } from "./ast.js";
import { convert, heldVector, type Report } from "./bind.js";
import { wireOf } from "./fields.js";
import type { Range } from "./messages.js";
import { functionOf, number, titleOf, type OutputSpec, type ParamType } from "./names.js";
import { describe, type GroupParam, type ParamsFunction, type Value, type WireValue } from "./values.js";

/** The parameter types that become sockets of the group. The others can only fill settings. */
const SOCKETS = new Set<ParamType>(["float", "vec3", "color", "sdf", "surface"]);

function typeOf(decl: Param, value: Value | undefined): ParamType | undefined {
  if (decl.type !== undefined) {
    return decl.type.name === "shape" ? "sdf" : (decl.type.name as ParamType);
  }
  switch (value?.kind) {
    case "num":
      return "float";
    case "vec":
      return decl.value?.kind === "color" ? "color" : "vec3";
    case "bool":
      return "bool";
    case "str":
      return "text";
    case "material":
      return "material";
    default:
      return undefined;
  }
}

function defaultText(v: Value | undefined): string | undefined {
  switch (v?.kind) {
    case "num":
      return number(v.value);
    case "vec":
      return `[${v.value.map(number).join(", ")}]`;
    case "bool":
      return String(v.value);
    case "str":
      return JSON.stringify(v.value);
    case "material":
      return v.name;
    default:
      return undefined;
  }
}

/** A parameter of a group from its declaration and evaluated default, or undefined after reporting what's wrong. */
export function groupParam(group: string, family: GraphFamily, decl: Param, value: Value | undefined, report: Report): GroupParam | undefined {
  if (value?.kind === "error") {
    return undefined;
  }
  const type = typeOf(decl, value);
  const { name, nameRange } = decl;
  if (type === undefined) {
    const why = value === undefined ? `${name} needs a type or a default, as in ${name}: shape or ${name} = 1` : `A parameter's default can't be ${describe(value)}`;
    return void report(why, decl.value?.range ?? nameRange);
  }
  if ((type === "sdf" || type === "surface") && value !== undefined) {
    return void report(`A ${decl.type!.name} parameter can't have a default`, decl.value!.range);
  }
  if (type === (family === GraphFamily.IMPLICIT ? "surface" : "sdf")) {
    return void report(family === GraphFamily.IMPLICIT ? "Only a shader group can take surfaces" : "A shader group can't take shapes", decl.type!.range);
  }
  const param: GroupParam = {
    key: name,
    isInput: SOCKETS.has(type),
    type,
    uiName: titleOf(name),
    description: decl.doc ?? `${titleOf(name)} of the ${group}`,
    required: value === undefined,
    linkOnly: false,
    splat: type === "color",
    choices: {},
    range: undefined,
    defaultText: defaultText(value),
    value: undefined,
    uses: [],
  };
  if (value !== undefined) {
    const range = decl.value!.range;
    // the default has to fit the written type, as an argument would
    if (value.kind === "wire" || value.kind === "field" || convert({ name: group, description: "", params: [], outputs: [] }, param, { name, value, range, whole: range }, new Set(), report) === undefined) {
      return value.kind === "wire" || value.kind === "field" ? void report(`A parameter's default can't be ${describe(value)}`, range) : undefined;
    }
    param.value = value;
  }
  return param;
}

/** The source of a group's parameters in its body. */
export function paramsFunction(group: string, params: readonly GroupParam[]): ParamsFunction {
  const outputs = params.filter((p) => p.isInput).map((p) => ({ key: p.key, type: p.type as WireType, description: p.description }));
  return { kind: "params", name: group, description: "", params, outputs };
}

/** What a group's output links to, or undefined after reporting why it can't be one. */
export function groupResult(family: GraphFamily, v: Value, range: Range, report: Report): WireValue | undefined {
  const wire =
    v.kind === "wire"
      ? v
      : v.kind === "field"
        ? wireOf(v)
        : v.kind === "vec" && v.value.length === 3
          ? heldVector(v.value, range)
          : v.kind === "num"
            ? ({ kind: "wire", type: "float", call: { fn: functionOf("MathValue"), args: new Map([["value", v.value]]), range }, out: "value" } as const)
            : undefined;
  if (wire === undefined) {
    return v.kind === "error" ? undefined : void report(`A group can't return ${describe(v)}`, range);
  }
  if (wire.type === (family === GraphFamily.IMPLICIT ? "surface" : "sdf")) {
    return void report(family === GraphFamily.IMPLICIT ? "Only a shader group can return a surface" : "A shader group can't return a shape", range);
  }
  return wire;
}

const RESULT_KEYS: Record<WireType, string> = { float: "value", vec3: "vector", color: "color", sdf: "shape", surface: "surface" };

/** The key of a group's only output. */
export function resultKey(type: WireType): string {
  return RESULT_KEYS[type];
}

export function outputSpec(key: string, type: WireType, doc: string | undefined, group: string): OutputSpec {
  return { key, type, description: doc ?? `The ${key} of the ${group}` };
}
