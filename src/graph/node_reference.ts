import { BoolProperty, EnumProperty, StringProperty, Vec3Property, nodegraph, type ToolProperty } from "../pathux_core.js";
import { GraphFamily } from "../core/document/families.js";
import { AppNode, nodeFamilyOf, type NodeFamily } from "./base.js";
import "./nodes/index.js";

/*
 * Writes docs/node-reference.md from what the node classes say about themselves. The app doesn't
 * import this; tests/node_reference.test.ts does.
 */

const SECTIONS: [NodeFamily, string, string][] = [
  [GraphFamily.IMPLICIT, "Implicit nodes", "These build the shape, in the Implicit Graph editor."],
  [GraphFamily.SHADER, "Shader nodes", "These build a material, in the Shader Graph editor."],
  ["both", "Nodes in both graphs", "Numbers and vectors, the same in either graph."],
];

const TYPE_NAMES: Record<string, string> = { float: "number", vec3: "vector", color: "color", sdf: "shape", surface: "surface" };

function number(v: number): string {
  return String(Number(v.toPrecision(6)));
}

/** A property's value as the tables show it. */
function valueText(prop: ToolProperty): string {
  const v = prop.getValue() as unknown;
  if (prop instanceof EnumProperty) {
    const key = Object.keys(prop.values).find((k) => prop.values[k] === v) ?? String(v);
    return prop.ui_value_names[key] ?? key;
  }
  if (prop instanceof BoolProperty) {
    return v === true ? "on" : "off";
  }
  if (prop instanceof StringProperty) {
    return `\`${prop.getValue()}\``;
  }
  if (prop instanceof Vec3Property) {
    return Array.from(prop.getValue(), number).join(", ");
  }
  return typeof v === "number" ? number(v) : String(v);
}

function row(...cells: string[]): string {
  return `| ${cells.map((c) => c.replaceAll("|", "\|").replaceAll("\n", " ")).join(" | ")} |`;
}

function nodeText(cls: nodegraph.NodeTypeConstructor): string[] {
  const node = new cls();
  const out = [`### ${node.getUIName()}`, "", node.getDescription(), ""];
  const rows: string[] = [];
  for (const s of Object.values(node.inputs)) {
    const p = s.defaultProp;
    rows.push(row(p.uiname ?? s.name, TYPE_NAMES[s.type] ?? s.type, s.defaultIsEditable ? valueText(p) : "", p.description ?? ""));
  }
  for (const p of Object.values(node.props)) {
    const kind = p instanceof EnumProperty ? `setting: ${Object.keys(p.values).join(", ")}` : "setting";
    rows.push(row(p.uiname ?? "", kind, valueText(p), p.description ?? ""));
  }
  if (rows.length > 0) {
    out.push("| Input | Kind | Default | What it does |", "|---|---|---|---|", ...rows, "");
  }
  const outputs = Object.values(node.outputs);
  if (outputs.length > 0) {
    const text = outputs.map((s) => `${s.defaultProp.uiname ?? s.name} (${TYPE_NAMES[s.type] ?? s.type})`);
    out.push(`Output${outputs.length > 1 ? "s" : ""}: ${text.join(", ")}.`, "");
  }
  return out;
}

/** The whole reference, as markdown. */
export function nodeReference(): string {
  const classes = [...nodegraph.NodeClasses.values()].filter(
    (cls) => (cls as unknown as typeof AppNode).prototype instanceof AppNode && (cls as unknown as typeof AppNode).listed
  );
  const out = [
    "# Node reference",
    "",
    "Generated from the node classes. Don't edit it; run `UPDATE_GOLDEN=1 npx vitest run tests/node_reference.test.ts`.",
    "",
  ];
  for (const [family, title, about] of SECTIONS) {
    out.push(`## ${title}`, "", about, "");
    for (const cls of classes) {
      if (nodeFamilyOf(cls) === family && Object.hasOwn(cls, "graphDef")) {
        out.push(...nodeText(cls as unknown as nodegraph.NodeTypeConstructor));
      }
    }
  }
  return out.join("\n").trimEnd() + "\n";
}
