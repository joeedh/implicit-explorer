import type { Document } from "../core/document/document.js";
import { layout } from "../graph/build.js";
import { ImpOutput } from "../graph/nodes/index.js";
import type { Report } from "./bind.js";
import { Evaluator, type EvalOptions } from "./eval.js";
import { Builder, type SourceMap } from "./lowering.js";
import { sameRange, type SceneMessage, type SourceFile } from "./messages.js";
import { cutOpen, type Section } from "./section.js";
import { applySettings } from "./settings.js";

export interface BuiltScene {
  /** The names that its render { } sets. */
  settings: string[];
  /** Complete only when no message is an error. */
  document: Document;
  sourceMap: SourceMap;
  messages: SceneMessage[];
}

export interface SceneOptions extends EvalOptions {
  /** What messages call the scene. */
  path?: string;
  /** Cuts the shape open. */
  section?: Section;
}

/** The scene's own messages in the order of the text, then those of each import. */
function inOrder(messages: SceneMessage[], main: SourceFile): SceneMessage[] {
  const files = [main, ...new Set(messages.flatMap((m) => (m.range !== undefined && m.range.file !== main ? [m.range.file] : [])))];
  const rank = ({ range }: SceneMessage) => (range === undefined ? files.length : files.indexOf(range.file));
  return messages.sort((a, b) => rank(a) - rank(b) || (a.range?.start ?? 0) - (b.range?.start ?? 0));
}

/** Builds a document from the text of a scene. It never throws for a mistake in the text. */
export function buildScene(source: string, { path = "scene", section, ...options }: SceneOptions = {}): BuiltScene {
  const main: SourceFile = { path, source };
  const messages: SceneMessage[] = [];
  const report: Report = (message, range, warning = false) => {
    if (!messages.some((m) => m.message === message && sameRange(m.range, range))) {
      messages.push({ message, range, warning, trace: [] });
    }
  };
  const parts = new Evaluator(messages, options).run(main);

  const builder = new Builder(report, path, parts.groups);
  const { document, sourceMap } = builder;
  for (const m of parts.materials) {
    builder.material(m);
  }
  const out = new ImpOutput();
  document.implicitGraph.add(out);
  if (parts.shape !== undefined) {
    builder.shape(section !== undefined ? cutOpen(parts.shape, section) : parts.shape, out.inputs.shape);
  }
  // an import's materials come in with the shape, so this is the first moment to know there are none
  if (document.materials.length === 0) {
    document.addMaterial("Default");
  }

  applySettings(document.renderSettings, parts.settings, report);
  for (const [graph] of document.rootGraphs()) {
    layout(graph);
  }
  return { document, settings: parts.settings.map((s) => s.name), sourceMap, messages: inOrder(messages, main) };
}
