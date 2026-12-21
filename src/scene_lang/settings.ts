import { BlueMethod, DebugView, RenderMode, RenderResolution, Tonemap } from "../core/document/render_enums.js";
import { RenderSettings } from "../core/document/render_settings.js";
import { choiceList, pickChoice, type Report } from "./bind.js";
import type { SettingPart } from "./eval.js";
import { suggest } from "./messages.js";
import { describe } from "./values.js";

/** An enum's names, as choices: PATH_TRACE is pathTrace. */
function choicesOf(e: Record<string, string | number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(e)) {
    if (typeof v === "number") {
      out[k.toLowerCase().replace(/_(.)/g, (_, c: string) => c.toUpperCase())] = v;
    }
  }
  return out;
}

const CHOICES: Record<string, Record<string, number>> = {
  mode: choicesOf(RenderMode),
  resolution: choicesOf(RenderResolution),
  blueMethod: choicesOf(BlueMethod),
  tonemap: choicesOf(Tonemap),
  debugView: choicesOf(DebugView),
};

/** The names of the renderer's debug views, with their values. */
export function debugViews(): Readonly<Record<string, number>> {
  return CHOICES.debugView;
}

const INTEGERS = new Set(["previewSamples", "targetSamples", "maxBounces"]);

type Fields = Record<string, unknown>;

/** The settings render { } takes, with their defaults as the language writes them. */
export function settingNames(): { name: string; defaultText: string; choices: string }[] {
  const rs = new RenderSettings() as unknown as Fields;
  return Object.keys(rs).map((name) => {
    const v = rs[name];
    const c = CHOICES[name];
    if (c !== undefined) {
      return { name, defaultText: `"${Object.keys(c).find((k) => c[k] === v)}"`, choices: choiceList(c) };
    }
    return { name, defaultText: typeof v === "object" ? `[${Array.from(v as ArrayLike<number>, (x) => Number(x.toPrecision(6))).join(", ")}]` : String(v), choices: "" };
  });
}

/** Sets what render { } gives, and reports what it can't. */
export function applySettings(rs: RenderSettings, parts: readonly SettingPart[], report: Report) {
  const fields = rs as unknown as Fields;
  const seen = new Set<string>();
  for (const { name, nameRange, value: v, range } of parts) {
    if (!Object.hasOwn(fields, name)) {
      report(`There's no render setting "${name}"${suggest(name, Object.keys(fields))}`, nameRange);
      continue;
    }
    if (seen.has(name)) {
      report(`${name} is set twice`, nameRange);
    }
    seen.add(name);
    if (v.kind === "error") {
      continue;
    }

    const old = fields[name];
    const choices = CHOICES[name];
    const wrong = (want: string) => report(`${name} takes ${want}, not ${describe(v)}`, range);
    if (choices !== undefined) {
      const picked = v.kind === "str" ? pickChoice(choices, v.value) : undefined;
      if (picked === undefined) {
        report(`${name} is one of ${choiceList(choices)}`, range);
      } else {
        fields[name] = picked;
      }
    } else if (typeof old === "boolean") {
      if (v.kind === "bool") {
        fields[name] = v.value;
      } else {
        wrong("true or false");
      }
    } else if (typeof old === "number") {
      if (v.kind !== "num" || (INTEGERS.has(name) && !Number.isInteger(v.value))) {
        wrong(INTEGERS.has(name) ? "a whole number" : "a number");
      } else {
        fields[name] = v.value;
      }
    } else if (v.kind === "vec" && v.value.length === 3) {
      const to = old as Record<number, number>;
      v.value.forEach((x, i) => (to[i] = x));
    } else {
      wrong("a vector");
    }
  }
}
