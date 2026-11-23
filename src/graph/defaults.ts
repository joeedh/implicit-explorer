import type { nodegraph } from "../pathux_core.js";
import { ImpOutput, ImpSphere } from "./nodes/implicit/index.js";
import { ShdOutput, ShdPrincipled } from "./nodes/shader/index.js";
import "./nodes/index.js";

/** What a new document's implicit graph starts with: a sphere wired to the output. */
export function populateImplicitGraph(graph: nodegraph.Graph) {
  const sphere = new ImpSphere();
  const out = new ImpOutput();
  sphere.pos[0] = -200;
  graph.add(sphere);
  graph.add(out);
  graph.connect(sphere.outputs.shape, out.inputs.shape);
}

/** What a new material's graph starts with: a principled surface wired to the output. */
export function populateMaterialGraph(graph: nodegraph.Graph) {
  const surf = new ShdPrincipled();
  const out = new ShdOutput();
  surf.pos[0] = -220;
  graph.add(surf);
  graph.add(out);
  graph.connect(surf.outputs.surface, out.inputs.surface);
}
