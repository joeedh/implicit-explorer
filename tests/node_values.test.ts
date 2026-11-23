import { describe, expect, it } from "vitest";
import { FloatProperty, nodegraph, Vec3Property } from "../src/pathux_core.js";
import { Document } from "../src/core/document/document.js";
import { readFile, writeFile } from "../src/core/file/file_format.js";
import { restoreDocument, snapshotDocument } from "../src/core/file/snapshot.js";
import { AppNode } from "../src/graph/base.js";
import "../src/graph/nodes/index.js";
import { emptyDoc } from "./helpers.js";

type Graph = nodegraph.Graph;

/** Every app node type, each with a value of its own in every number and vector it has. */
function fillGraph(graph: Graph) {
  let next = 1;
  for (const cls of [...nodegraph.NodeClasses.values()]) {
    if (!(cls.prototype instanceof AppNode) || (cls as typeof AppNode).graphDef === AppNode.graphDef) {
      continue;
    }
    const node = new cls();
    graph.add(node);
    const props = [...Object.values(node.inputs).map((s) => s.defaultProp), ...Object.values(node.props)];
    for (const prop of props) {
      if (prop instanceof Vec3Property) {
        prop.setValue([next, next + 0.25, next + 0.5]);
        next++;
      } else if (prop instanceof FloatProperty) {
        prop.setValue(next++);
      }
    }
  }
}

function values(graph: Graph): Record<string, string> {
  const out: Record<string, string> = {};
  for (const n of graph.nodes) {
    for (const k in n.inputs) {
      out[`${n.def.typeName}.${k}`] = String(n.inputs[k].defaultProp.getValue());
    }
    for (const k in n.props) {
      out[`${n.def.typeName}.props.${k}`] = String(n.props[k].getValue());
    }
  }
  return out;
}

describe("values typed into nodes", () => {
  const make = () => {
    const doc = emptyDoc();
    fillGraph(doc.implicitGraph);
    const before = values(doc.implicitGraph);
    expect(Object.keys(before).length).toBeGreaterThan(60);
    expect(before["ShdPrincipled.baseColor"]).not.toBe(values(Document.create().materials[0].graph)["ShdPrincipled.baseColor"]);
    return { doc, before };
  };

  it("survive a file", () => {
    const { doc, before } = make();
    expect(values(readFile(writeFile({ document: doc })).document!.implicitGraph)).toEqual(before);
  });

  it("survive undo, which restores a snapshot", () => {
    const { doc, before } = make();
    expect(values(restoreDocument(snapshotDocument(doc)).implicitGraph)).toEqual(before);
  });

  it("survive duplicating a material", async () => {
    const doc = Document.create();
    fillGraph(doc.materials[0].graph);
    const before = values(doc.materials[0].graph);
    expect(values((await doc.duplicateMaterial(1)).graph)).toEqual(before);
  });
});
