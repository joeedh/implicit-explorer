import { GraphFamily } from "../core/document/families.js";
import { CONSTANT_FUNCTIONS } from "./constants.js";
import { nodeFunctions, signature, type NodeFunction, type ParamSpec } from "./names.js";
import { settingNames } from "./settings.js";
import { SPECIAL_FUNCTIONS } from "./special.js";

/*
 * What the language offers, from the node classes and the function tables: the text of
 * docs/scene-functions.md and of "tools/scene.mjs functions".
 */

/** Math functions that take any number of arguments, or only make sense on fields. */
const MORE_MATH: Record<string, string> = {
  vec2: "vec2(x, y)",
  vec3: "vec3(x, y, z)",
  vec4: "vec4(x, y, z, w)",
  any: "any(condition)",
  all: "all(condition)",
};

function paramText(p: ParamSpec): string {
  const choices = Object.keys(p.choices);
  const setting = p.isInput ? "" : " (setting)";
  return `- \`${p.key}\`${setting}: ${p.description}${choices.length > 0 ? `. One of ${choices.map((c) => `\`"${c}"\``).join(", ")}` : ""}`;
}

function nodeText(fn: NodeFunction): string {
  const out = [`### ${fn.name}`, "", `\`${signature(fn)}\``, "", fn.description, ""];
  if (fn.params.length > 0) {
    out.push(...fn.params.map(paramText), "");
  }
  if (fn.outputs.length > 1) {
    out.push(`Outputs: ${fn.outputs.map((o) => `\`.${o.key}\` (${o.description})`).join(", ")}.`, "");
  }
  return out.join("\n");
}

/** One function in full, or undefined when there's none of that name. */
export function describeFunction(name: string): string | undefined {
  const special = SPECIAL_FUNCTIONS.get(name);
  if (special !== undefined) {
    return `### ${name}\n\n\`${special.usage}\`\n\n${special.description}\n`;
  }
  const node = nodeFunctions().get(name);
  if (node !== undefined) {
    return nodeText(node);
  }
  const args = CONSTANT_FUNCTIONS.get(name);
  const usage = args !== undefined ? `${name}(${args.join(", ")})` : Object.hasOwn(MORE_MATH, name) ? MORE_MATH[name] : undefined;
  return usage !== undefined ? `### ${name}\n\n\`${usage}\`\n` : undefined;
}

/** Every function on a line of its own. */
export function functionList(): string {
  const lines = [...SPECIAL_FUNCTIONS.values()].map((f) => f.usage);
  // a node function that a special one stands in front of is listed once
  lines.push(...[...nodeFunctions().values()].filter((f) => !SPECIAL_FUNCTIONS.has(f.name)).map(signature));
  lines.push(...[...CONSTANT_FUNCTIONS].map(([name, args]) => `${name}(${args.join(", ")})`), ...Object.values(MORE_MATH));
  return lines.join("\n");
}

/** docs/scene-functions.md */
export function functionReference(): string {
  const out = [
    "# Scene language functions",
    "",
    "Generated from the node classes. Don't edit it; run `UPDATE_GOLDEN=1 npx vitest run tests/scene_lang.test.ts`.",
    "The language itself is described in [scene-language.md](scene-language.md).",
    "",
    "Arguments go in the order shown, or by name. One without a default is required, and one with a `?` does something",
    "of its own when it's left out. A setting can't change over space.",
    "",
    "## Building and combining",
    "",
    ...[...SPECIAL_FUNCTIONS.keys()].map((name) => describeFunction(name)!),
  ];
  const sections: [string, (f: NodeFunction) => boolean][] = [
    ["## Shapes", (f) => f.family === GraphFamily.IMPLICIT],
    ["## Materials", (f) => f.family === GraphFamily.SHADER],
    ["## In shapes and materials", (f) => f.family === "both"],
  ];
  for (const [title, has] of sections) {
    out.push(title, "", ...[...nodeFunctions().values()].filter((f) => has(f) && !SPECIAL_FUNCTIONS.has(f.name)).map(nodeText));
  }
  out.push("## Math", "", "For constants and fields alike, with the rules of Expression scripts. Angles are in radians.", "");
  out.push(...[...CONSTANT_FUNCTIONS].map(([name, args]) => `- \`${name}(${args.join(", ")})\``), ...Object.values(MORE_MATH).map((m) => `- \`${m}\``), "");
  out.push("## Render settings", "", "What `render { }` takes, with the defaults.", "");
  out.push(...settingNames().map((s) => `- \`${s.name}: ${s.defaultText}\`${s.choices !== "" ? `, one of ${s.choices}` : ""}`), "");
  return out.join("\n");
}
