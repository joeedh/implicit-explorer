import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileDocument } from "../src/graph/codegen/index.js";
import { BUILTINS } from "../src/graph/expr/index.js";
import { ImpExpr, ImpOutput } from "../src/graph/nodes/index.js";
import { SAMPLES } from "../src/samples/list.js";
import { add, emptyDoc, link } from "./helpers.js";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n");
const guide = read("docs/user-guide.md");

describe("the docs", () => {
  it.each(["readme.md", "docs/user-guide.md", "docs/architecture.md", "docs/setup.md"])("%s has no dead links", (path) => {
    for (const [, target] of read(path).matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      if (!/^[a-z]+:/.test(target)) {
        expect(existsSync(new URL(target, new URL(path, root))), target).toBe(true);
      }
    }
  });

  it("the guide names every sample", () => {
    for (const s of SAMPLES) {
      expect(guide).toContain(`| ${s.title} |`);
    }
  });

  it("the guide names every expression function", () => {
    const section = guide.slice(guide.indexOf("- **Functions:**"), guide.indexOf("- **Comments**"));
    const words = new Set(section.match(/[a-z0-9]+/g));
    expect(Object.keys(BUILTINS).filter((name) => !words.has(name))).toEqual([]);
  });

  it("the guide's example script compiles", () => {
    const script = /```\n(let [^`]*)```/.exec(guide)![1];
    const doc = emptyDoc();
    const expr = add(doc.implicitGraph, new ImpExpr());
    expr.props.script.setValue(script as never);
    link(doc.implicitGraph, expr, "result", add(doc.implicitGraph, new ImpOutput()), "shape");
    expect(compileDocument(doc).messages).toEqual([]);
  });

  it("every plan and tool that CLAUDE.md and the architecture page name exists", () => {
    const text = read("CLAUDE.md") + read("docs/architecture.md");
    const paths = new Set([...text.matchAll(/\b(?:docs\/plans|tools|src|tests)\/[\w./-]*\w\.(?:md|mjs|ts|txt)\b/g)].map((m) => m[0]));
    expect(paths.size).toBeGreaterThan(20);
    expect([...paths].filter((p) => !existsSync(new URL(p, root)))).toEqual([]);
  });
});
