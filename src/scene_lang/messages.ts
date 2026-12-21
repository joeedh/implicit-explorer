/** The text of one scene. */
export interface SourceFile {
  /** What messages call it. */
  path: string;
  source: string;
}

/** A piece of a scene's text, as offsets [start, end). It names its file, since a scene can import others. */
export interface Range {
  file: SourceFile;
  start: number;
  end: number;
}

/** Something to tell the author of a scene. */
export interface SceneMessage {
  message: string;
  /** Undefined for a message about the scene as a whole. */
  range: Range | undefined;
  /** Warnings don't stop the scene from being built. */
  warning: boolean;
  /** The fn calls it happened in, innermost first. */
  trace: { name: string; range: Range }[];
}

export function hasErrors(messages: readonly SceneMessage[]): boolean {
  return messages.some((m) => !m.warning);
}

export function sameRange(a: Range | undefined, b: Range | undefined): boolean {
  return a?.file === b?.file && a?.start === b?.start && a?.end === b?.end;
}

/** 1-based line and column of an offset, and the text of its line. */
export function locate(source: string, offset: number): { line: number; col: number; text: string } {
  const start = source.lastIndexOf("\n", offset - 1) + 1;
  const end = source.indexOf("\n", offset);
  const text = source.slice(start, end < 0 ? source.length : end).replace(/\r$/, "");
  return { line: source.slice(0, start).split("\n").length, col: offset - start + 1, text };
}

/**
 * A message as a compiler prints it: the place, the text, and the source line with the range marked.
 * `scene` names the scene, for messages about all of it.
 */
export function formatMessage(m: SceneMessage, scene: string): string {
  const kind = m.warning ? "warning" : "error";
  if (m.range === undefined) {
    return `${scene}: ${kind}: ${m.message}`;
  }
  const file = m.range.file.path;
  const at = locate(m.range.file.source, m.range.start);
  const width = Math.max(1, Math.min(m.range.end - m.range.start, at.text.length - at.col + 1));
  const out = [`${file}:${at.line}:${at.col}: ${kind}: ${m.message}`, `  ${at.text}`, `  ${" ".repeat(at.col - 1)}${"^".repeat(width)}`];
  for (const call of m.trace) {
    const c = locate(call.range.file.source, call.range.start);
    out.push(`  in ${call.name}, called at ${call.range.file.path}:${c.line}:${c.col}`);
  }
  return out.join("\n");
}

/** How many letters to add, drop, change or swap with their neighbor to turn a into b. */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) {
    d[0][j] = j;
  }
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

/** The ending of an "unknown name" message: the nearest known name when one is close, or "". */
export function suggest(name: string, known: Iterable<string>): string {
  let best = "";
  // less than the whole name, or "b" would suggest "a"
  let bestDistance = Math.min(name.length, Math.max(1, Math.floor(name.length / 3)) + 1);
  for (const k of known) {
    const starts = name.length > 2 && k.toLowerCase().startsWith(name.toLowerCase());
    const d = starts ? 1 : editDistance(name.toLowerCase(), k.toLowerCase());
    if (d < bestDistance) {
      best = k;
      bestDistance = d;
    }
  }
  return best === "" ? "" : `. Did you mean "${best}"?`;
}
