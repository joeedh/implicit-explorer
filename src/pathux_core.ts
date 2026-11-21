/**
 * Headless subset of path.ux: path-controller (data API, tool system, nstructjs, vector
 * math) and the graph model. Code that unit tests import goes through here, because the
 * full barrel in pathux.ts needs a DOM. Both barrels share the same module instances.
 */
export * from "../extern/path.ux/scripts/path-controller/controller.js";
import * as nodegraph from "../extern/path.ux/scripts/graph/index.js";
export { nodegraph };
export type { StructReader } from "../extern/path.ux/scripts/path-controller/util/nstructjs.js";
