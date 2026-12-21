/**
 * The scene language: text that builds a whole document. It's headless, and the app doesn't bundle
 * it; tools/scene.mjs runs it. See docs/scene-language.md and docs/plans/0012-scene-language.md.
 */
export { buildScene, type BuiltScene, type SceneOptions } from "./build.js";
export { checkScene, sceneSummary, type CheckedScene } from "./check.js";
export { nodeKey } from "../graph/node_key.js";
export type { SourceMap } from "./lowering.js";
export { formatMessage, hasErrors, type SceneMessage, type SourceFile } from "./messages.js";
export { debugViews } from "./settings.js";
export { listItems } from "./parser.js";
export type { Section } from "./section.js";
export { describeFunction, functionList, functionReference } from "./reference.js";
