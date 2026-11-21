import { describe, expect, it } from "vitest";
import { nstructjs } from "../src/pathux_core.js";
import { Node, registerNodeType, type NodeDef } from "../extern/path.ux/scripts/graph/node.js";
import { FloatSocket } from "../extern/path.ux/scripts/graph/sockets_std.js";
import { FloatProperty } from "../extern/path.ux/scripts/path-controller/toolsys/toolprop.js";
import { Document } from "../src/core/document/document.js";
import { readFile, writeFile } from "../src/core/file/file_format.js";
import { UnknownStruct } from "../src/core/file/unknown_class.js";

class ProbeKeepNode extends Node {
  static override graphDef(): NodeDef {
    return { typeName: "ProbeKeepNode", uiName: "Keep", inputs: { a: new FloatSocket("in") } };
  }
}
registerNodeType(ProbeKeepNode);

class ProbeGoneNode extends Node {
  static override graphDef(): NodeDef {
    return {
      typeName: "ProbeGoneNode",
      uiName: "Gone",
      outputs: { value: new FloatSocket("out") },
      props: { value: new FloatProperty(2.5) },
    };
  }
}
registerNodeType(ProbeGoneNode);

describe("files referencing removed classes", () => {
  it("load, keeping the removed node as a placeholder instead of crashing", () => {
    const doc = Document.create();
    const gone = new ProbeGoneNode();
    const keep = new ProbeKeepNode();
    doc.implicitGraph.add(gone);
    doc.implicitGraph.add(keep);
    doc.implicitGraph.connect(gone.outputs.value, keep.inputs.a);
    const bytes = writeFile({ document: doc });

    const structName = (ProbeGoneNode as unknown as { structName: string }).structName;
    nstructjs.unregister(ProbeGoneNode as never);
    try {
      const loaded = readFile(bytes).document!;
      const nodes = [...loaded.implicitGraph.nodes];
      // The removed node comes back as an inert placeholder carrying its original data, not
      // as a graph Node; phase 3 swaps in a Node-shaped placeholder so the editor can show it.
      const placeholder = nodes.find((n) => n instanceof UnknownStruct) as UnknownStruct | undefined;
      expect(placeholder?._origClsname).toBe(structName);
      expect(nodes.some((n) => n instanceof ProbeKeepNode)).toBe(true);
    } finally {
      nstructjs.register(ProbeGoneNode as never);
    }
  });
});
