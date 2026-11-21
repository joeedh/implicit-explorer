import { FloatProperty, nodegraph, nstructjs } from "../pathux_core.js";
import { AppNode, type NodeFamily } from "./base.js";
import type { EmitContext, EmitOutputs } from "./codegen/context.js";

/**
 * Stand-in for a node whose class this build no longer has. It keeps the file's sockets
 * (as orphans) and links, so the editor can draw it and the file saves back unchanged.
 * Each missing class gets its own subclass, registered under the original struct name;
 * see core/file/unknown_class.ts.
 */
export class MissingNode extends AppNode {
  static STRUCT = nstructjs.inlineRegister(this, `implicit.MissingNode {}`);
  static override listed = false;

  /** The struct name of the class this stands in for. */
  static missingName = "";

  static override nodeFamily(): NodeFamily {
    return "both";
  }

  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "MissingNode",
      uiName: (node) => `Missing: ${(node.constructor as typeof MissingNode).missingName.replace(/^.*\./, "")}`,
      description: (node) =>
        `This file uses a node type, ${(node.constructor as typeof MissingNode).missingName}, that this version of the app doesn't have. Its settings and links are kept.`,
    };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    ctx.error(`${this.getUIName()}: this node type isn't available, so it outputs nothing`);
    return {};
  }
}

/** Stand-in for a socket whose class is missing; it keeps its links and saved default. */
export class MissingSocket extends nodegraph.NodeSocketBase {
  static STRUCT = nstructjs.inlineRegister(this, `implicit.MissingSocket {}`);
  static missingName = "";

  static socketDef(): nodegraph.SocketTypeDef {
    return { typeName: "MissingSocket", type: "missing", uiName: "Missing", color: "#c0504a" };
  }

  constructor(dir: nodegraph.SocketDir = "in") {
    super(dir);
    this.defaultProp = new FloatProperty(0).setDescription("This socket's type isn't available in this version of the app");
  }
}
