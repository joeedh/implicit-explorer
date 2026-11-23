import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nodegraph } from "../src/pathux_core.js";
import { AppNode } from "../src/graph/base.js";
import { nodeReference } from "../src/graph/node_reference.js";

const file = new URL("../docs/node-reference.md", import.meta.url);

describe("the node reference", () => {
  it("is up to date", () => {
    const text = nodeReference();
    if (process.env.UPDATE_GOLDEN === "1") {
      writeFileSync(file, text);
    }
    expect(text).toBe(readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
  });

  it("has every node the Add menus list, with every tooltip written", () => {
    const text = nodeReference();
    const listed = [...nodegraph.NodeClasses.values()].filter(
      (c) => (c as unknown as typeof AppNode).prototype instanceof AppNode && (c as unknown as typeof AppNode).listed && Object.hasOwn(c, "graphDef")
    );
    expect(listed.length).toBeGreaterThan(30);
    for (const cls of listed) {
      const node = new (cls as unknown as nodegraph.NodeTypeConstructor)();
      expect(text).toContain(`### ${node.getUIName()}\n\n${node.getDescription()}\n`);
      for (const p of [...Object.values(node.inputs).map((s) => s.defaultProp), ...Object.values(node.props)]) {
        expect(p.description, `${node.def.typeName}.${p.apiname}`).toBeTruthy();
      }
    }
    expect((text.match(/^### /gm) ?? []).length).toBe(listed.length);
  });
});
