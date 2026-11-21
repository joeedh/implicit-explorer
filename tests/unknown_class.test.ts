import { describe, expect, it } from "vitest";
import { nstructjs } from "../src/pathux_core.js";
import { Node, registerNodeType, type NodeDef } from "../extern/path.ux/scripts/graph/node.js";
import { NodeSocketBase, registerSocketType, type SocketTypeDef } from "../extern/path.ux/scripts/graph/socket.js";
import { FloatSocket } from "../extern/path.ux/scripts/graph/sockets_std.js";
import { FloatProperty } from "../extern/path.ux/scripts/path-controller/toolsys/toolprop.js";
import { Document } from "../src/core/document/document.js";
import { readFile, writeFile } from "../src/core/file/file_format.js";
import { snapshotDocument, restoreDocument } from "../src/core/file/snapshot.js";
import { forgetMissingClasses } from "../src/core/file/unknown_class.js";
import { MissingNode, MissingSocket } from "../src/graph/missing.js";

class ProbeKeepNode extends Node {
  static override graphDef(): NodeDef {
    return { typeName: "ProbeKeepNode", uiName: "Keep", inputs: { a: new FloatSocket("in") } };
  }
}
registerNodeType(ProbeKeepNode);

class ProbeGoneNode extends Node {
  static STRUCT = nstructjs.inlineRegister(this, `test.ProbeGoneNode {\n  extra : float;\n}`);
  extra = 0;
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

class ProbeGoneSocket extends NodeSocketBase {
  static STRUCT = nstructjs.inlineRegister(this, `test.ProbeGoneSocket {}`);
  static socketDef(): SocketTypeDef {
    return { typeName: "ProbeGoneSocket", type: "float" };
  }
  constructor(dir: "in" | "out" = "in") {
    super(dir);
    this.defaultProp = new FloatProperty(0);
  }
}
registerSocketType(ProbeGoneSocket);

class ProbeSockNode extends Node {
  static override graphDef(): NodeDef {
    return { typeName: "ProbeSockNode", outputs: { o: new ProbeGoneSocket("out") } };
  }
}
registerNodeType(ProbeSockNode);

/** Loads bytes with cls's struct unregistered, then restores it. */
function loadWithout<T>(classes: object[], bytes: Uint8Array, cb: (doc: Document) => T): T {
  for (const c of classes) {
    nstructjs.unregister(c as never);
  }
  try {
    return cb(readFile(bytes).document!);
  } finally {
    forgetMissingClasses();
    for (const c of classes) {
      nstructjs.register(c as never);
    }
  }
}

describe("files referencing removed classes", () => {
  it("keep a removed node, its fields and its links through snapshot, save and reload", () => {
    const doc = Document.create();
    const gone = new ProbeGoneNode();
    gone.extra = 1.25;
    gone.props.value.setValue(7);
    const keep = new ProbeKeepNode();
    doc.implicitGraph.add(gone);
    doc.implicitGraph.add(keep);
    doc.implicitGraph.connect(gone.outputs.value, keep.inputs.a);

    const resaved = loadWithout([ProbeGoneNode], writeFile({ document: doc }), (loaded) => {
      const nodes = [...loaded.implicitGraph.nodes];
      const placeholder = nodes.find((n) => n instanceof MissingNode) as MissingNode & { extra?: number };
      expect((placeholder.constructor as typeof MissingNode).missingName).toBe("test.ProbeGoneNode");
      expect(placeholder.getUIName()).toBe("Missing: ProbeGoneNode");
      expect(placeholder.extra).toBe(1.25);
      expect(placeholder.outputs.value.orphaned).toBe(true);
      const keep2 = nodes.find((n) => n instanceof ProbeKeepNode)!;
      expect(keep2.inputs.a.edges[0]).toBe(placeholder.outputs.value);

      // Undo snapshots of a document holding a placeholder used to throw "Unknown struct".
      const restored = restoreDocument(snapshotDocument(loaded));
      expect([...restored.implicitGraph.nodes].some((n) => n instanceof MissingNode)).toBe(true);
      return writeFile({ document: loaded });
    });

    const back = readFile(resaved).document!;
    const node = [...back.implicitGraph.nodes].find((n) => n instanceof ProbeGoneNode) as ProbeGoneNode;
    expect(node.extra).toBe(1.25);
    expect(node.props.value.getValue()).toBe(7);
    const keep3 = [...back.implicitGraph.nodes].find((n) => n instanceof ProbeKeepNode)!;
    expect(keep3.inputs.a.edges[0]).toBe(node.outputs.value);
  });

  it("keep a socket of a removed class, with its links", () => {
    const doc = Document.create();
    const src = new ProbeSockNode();
    const keep = new ProbeKeepNode();
    doc.implicitGraph.add(src);
    doc.implicitGraph.add(keep);
    doc.implicitGraph.connect(src.outputs.o, keep.inputs.a);

    const resaved = loadWithout([ProbeGoneSocket], writeFile({ document: doc }), (loaded) => {
      const node = [...loaded.implicitGraph.nodes].find((n) => n instanceof ProbeSockNode)!;
      expect(node.outputs.o).toBeInstanceOf(MissingSocket);
      expect(node.outputs.o.edges.length).toBe(1);
      return writeFile({ document: loaded });
    });

    const back = readFile(resaved).document!;
    const node = [...back.implicitGraph.nodes].find((n) => n instanceof ProbeSockNode)!;
    expect(node.outputs.o).toBeInstanceOf(ProbeGoneSocket);
    expect(node.outputs.o.edges.length).toBe(1);
  });
});
