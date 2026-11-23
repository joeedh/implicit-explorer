import { GraphFamily } from "../../../core/document/families.js";
import { AppNode, type NodeFamily } from "../../base.js";

/** Shader-family nodes: they build a material's surface from the shading inputs. */
export class ShaderNode extends AppNode {
  static override nodeFamily(): NodeFamily {
    return GraphFamily.SHADER;
  }
}
