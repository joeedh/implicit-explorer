import { GraphFamily } from "../../../core/document/families.js";
import { AppNode, type NodeFamily } from "../../base.js";

/** Implicit-family nodes; the shape-building half of the app. */
export class ImplicitNode extends AppNode {
  static override nodeFamily(): NodeFamily {
    return GraphFamily.IMPLICIT;
  }
}

/** Socket text for the shape output every shape node has. */
export const SHAPE_OUT = { uiName: "Shape", description: "The resulting shape" };
