import { EnumProperty, nodegraph, type Container } from "../../pathux.js";
import { materialLabels } from "../../core/document/material.js";
import { ImpSetMaterial } from "../../graph/nodes/implicit/index.js";
import { ExprSetSpecOp, type ExprSpec } from "../../core/ops/expr_ops.js";
import type { AppToolContext } from "../../core/context.js";
import { EXPR_TYPES, ExprNodeBase, specProblem, type ExprInput } from "../../graph/nodes/expr_node.js";
import type { WireType } from "../../graph/sockets.js";
import { readNodeProp, type NodeMessage } from "../../graph/codegen/index.js";

export interface NodePropertiesArgs {
  graph: nodegraph.Graph | undefined;
  graphPath: string;
  node: nodegraph.Node | undefined;
  selectedCount: number;
  /** False on a group instance level, which takes value edits only. */
  editable: boolean;
  /** Compiler messages about this node. */
  messages: readonly NodeMessage[];
}

const TYPE_LABELS: Record<WireType, string> = {
  float: "Float",
  vec3: "Vector",
  color: "Color",
  sdf: "Shape",
  surface: "Surface",
};

function typeEnum(types: readonly WireType[]): Record<string, string> {
  return Object.fromEntries(types.map((t) => [TYPE_LABELS[t], t]));
}

/** What buildNodeProperties shows besides the node itself; the panel is rebuilt when it changes. */
export function nodePropertiesKey(node: nodegraph.Node): string {
  if (node instanceof ImpSetMaterial) {
    return JSON.stringify([readNodeProp(node, "material"), window._appstate.document.materials.map((m) => [m.id, m.name])]);
  }
  return node instanceof ExprNodeBase ? JSON.stringify([node.inputSpec, node.outputType]) : "";
}

/** Fills the node panel for the selection: the node's settings, and an expression's sockets. */
export function buildNodeProperties(panel: Container, args: NodePropertiesArgs) {
  const { node, graphPath } = args;
  if (args.graph === undefined) {
    panel.label("Nothing to show: this graph isn't available.");
    return;
  }
  if (node === undefined) {
    panel.label(args.selectedCount > 1 ? `${args.selectedCount} nodes selected.` : "Select a node to see its settings.");
    return;
  }

  panel.label(node.getUIName());
  const desc = node.getDescription();
  if (desc) {
    const l = panel.label(desc);
    l.style.opacity = "0.7";
    l.style.whiteSpace = "normal";
  }

  for (const m of args.messages) {
    const l = panel.label(m.warning ? `Warning: ${m.message}` : m.message);
    l.style.whiteSpace = "normal";
    l.style.color = m.warning ? "rgb(232, 176, 64)" : "rgb(232, 92, 74)";
  }

  const base = `${graphPath}.nodes[${JSON.stringify(node.id)}].props`;
  for (const key of nodegraph.nodePropKeys(node)) {
    const k = key as unknown as string;
    const path = `${base}['${k}'].value`;
    if (node instanceof ExprNodeBase && k === "script") {
      continue;
    }
    if (node instanceof ImpSetMaterial && k === "material") {
      buildMaterialPicker(panel, node, path);
      continue;
    }
    panel.prop(path);
  }

  if (node instanceof ExprNodeBase) {
    buildScript(panel, `${base}['script'].value`);
    buildSpecEditor(panel, node, graphPath, args.editable);
  }
}

/** Set Material's id, picked by name. The panel is rebuilt when the names or the id change. */
function buildMaterialPicker(panel: Container, node: ImpSetMaterial, path: string) {
  const labels = new Map([[0, "First material"], ...materialLabels(window._appstate.document.materials)]);
  const current = Math.max(0, Math.trunc(Number(readNodeProp(node, "material"))));
  if (!labels.has(current)) {
    labels.set(current, `Missing (${current})`);
  }

  // keyed by id with explicit labels: path.ux would rewrite names used as enum keys
  const items = new EnumProperty(current, Object.fromEntries([...labels.keys()].map((id) => [`m${id}`, id])));
  for (const [id, label] of labels) {
    items.ui_value_names[`m${id}`] = label;
  }
  const box = panel.listenum(undefined, {
    name: "Material",
    enumDef: items,
    defaultval: current,
    callback: (id) => {
      if (Number(id) !== current) {
        void panel.setPathValueUndo(panel.ctx, path, Number(id));
      }
    },
  });
  box.description = "The material this node gives its shape";
}

function buildScript(panel: Container, path: string) {
  const col = panel.col();
  col.label("Script");
  col.textarea(path);
}

/** Inputs and output type of an expression node, edited through ExprSetSpecOp. */
function buildSpecEditor(panel: Container, node: ExprNodeBase, graphPath: string, editable: boolean) {
  const sockets = panel.panel("Sockets");
  if (!editable) {
    sockets.label("Change an expression's sockets in the group's definition (Tab into the group).");
    return;
  }

  const types = EXPR_TYPES[node.family];
  const problemLabel = sockets.label("");
  problemLabel.style.color = "rgba(232, 92, 74, 1)";

  const apply = (inputs: ExprInput[], output: WireType) => {
    const problem = specProblem(node.family, inputs, output);
    if (problem !== undefined) {
      problemLabel.textContent = problem;
      return;
    }
    problemLabel.textContent = "";
    const ctx = panel.ctx as unknown as AppToolContext;
    const op = new ExprSetSpecOp();
    op.inputs.graphPath.setValue(graphPath);
    op.inputs.nodeId.setValue(JSON.stringify(node.id));
    op.inputs.spec.setValue(JSON.stringify({ inputs, output } satisfies ExprSpec));
    void ctx.toolstack.execTool(ctx, op);
  };
  const current = () => node.inputSpec.map((i) => ({ ...i }));

  node.inputSpec.forEach((input, index) => {
    const row = sockets.row();
    const name = row.textbox(undefined, input.name);
    name.description = "The name the script reads this input by";
    name.onend = (ok) => {
      if (ok && name.text !== input.name) {
        const next = current();
        next[index].name = name.text.trim();
        apply(next, node.outputType);
      }
    };
    const type = row.listenum(undefined, {
      name: "",
      enumDef: typeEnum(types),
      defaultval: input.type,
      callback: (id) => {
        const next = current();
        next[index].type = id as WireType;
        apply(next, node.outputType);
      },
    });
    type.description = "The input's type. A Shape input is evaluated in the script as name(point)";
    const remove = row.button("Remove", () => {
      const next = current();
      next.splice(index, 1);
      apply(next, node.outputType);
    });
    remove.description = `Remove the input "${input.name}"; its link is removed too`;
  });

  const add = sockets.button("Add input", () => {
    const taken = new Set(node.inputSpec.map((i) => i.name));
    let n = 1;
    while (taken.has(`in${n}`)) {
      n++;
    }
    apply([...current(), { name: `in${n}`, type: "float" }], node.outputType);
  });
  add.description = "Add an input socket the script can read";

  const outRow = sockets.row();
  outRow.label("Output");
  const out = outRow.listenum(undefined, {
    name: "Output",
    enumDef: typeEnum(types),
    defaultval: node.outputType,
    callback: (id) => apply(current(), id as WireType),
  });
  out.description = "The type of the script's result. For a Shape, the result is the distance to the surface";
}
