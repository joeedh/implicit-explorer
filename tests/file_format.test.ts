import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { nodegraph, nstructjs } from "../src/pathux_core.js";
import { Document } from "../src/core/document/document.js";
import { GraphFamily } from "../src/core/document/families.js";
import { RenderMode } from "../src/core/document/render_settings.js";
import { currentSchema, readFile, writeFile } from "../src/core/file/file_format.js";
import { restoreDocument, snapshotDocument } from "../src/core/file/snapshot.js";
import { FILE_VERSION } from "../src/core/version.js";

function makeDoc() {
  const doc = Document.create();
  doc.renderSettings.mode = RenderMode.PATH_TRACE;
  doc.renderSettings.targetSamples = 1024;
  doc.renderSettings.sunDirection[1] = -0.25;
  const mat = doc.addMaterial("Gold");
  doc.activeMaterialId = mat.id;
  doc.groups.save("implicit_group_1", GraphFamily.IMPLICIT, new nodegraph.GroupDef());
  return doc;
}

describe("file format", () => {
  it("round-trips a document through a file", () => {
    const doc = makeDoc();
    const loaded = readFile(writeFile({ document: doc }));

    expect(loaded.version).toEqual(FILE_VERSION);
    const d = loaded.document!;
    expect(d).toBeInstanceOf(Document);
    expect(d.renderSettings.mode).toBe(RenderMode.PATH_TRACE);
    expect(d.renderSettings.targetSamples).toBe(1024);
    expect(d.renderSettings.sunDirection[1]).toBeCloseTo(-0.25);
    expect(d.materials.map((m) => [m.id, m.name])).toEqual([
      [1, "Default"],
      [2, "Gold"],
    ]);
    expect(d.activeMaterial?.name).toBe("Gold");
    expect(d.nextMaterialId).toBe(3);
    expect(d.groups.entries.map((e) => [e.ref, e.family])).toEqual([["implicit_group_1", "implicit"]]);
    expect(d.groups.entries[0].def).toBeInstanceOf(nodegraph.GroupDef);
  });

  it("re-wires the group store seams on load, scoped by family", async () => {
    const d = readFile(writeFile({ document: makeDoc() })).document!;
    expect(d.implicitGraph.groupLoader).toBeTypeOf("function");
    expect(await d.implicitGraph.groupLoader!("implicit_group_1")).toBeInstanceOf(nodegraph.GroupDef);
    expect(await d.materials[0].graph.groupLoader!("implicit_group_1")).toBeUndefined();
    expect(d.materials[0].graph.newGroupRef!()).toBe("shader_group_1");
  });

  it("reads a file that sits inside a larger buffer (pooled Node Buffers)", () => {
    const bytes = writeFile({ document: makeDoc() });
    const big = new Uint8Array(bytes.length + 257).fill(0xcd);
    big.set(bytes, 64);
    const loaded = readFile(big.subarray(64, 64 + bytes.length));
    expect(loaded.document?.materials.length).toBe(2);
  });

  it("rejects a file with the wrong magic", () => {
    const bytes = writeFile({ document: makeDoc() });
    bytes[0] = "X".charCodeAt(0);
    expect(() => readFile(bytes)).toThrow();
  });
});

describe("snapshots", () => {
  it("round-trips a document for undo", () => {
    const doc = makeDoc();
    const restored = restoreDocument(snapshotDocument(doc));
    expect(restored).not.toBe(doc);
    expect(restored.renderSettings.targetSamples).toBe(1024);
    expect(restored.materials.map((m) => m.name)).toEqual(["Default", "Gold"]);
    expect(restored.implicitGraph.groupLoader).toBeTypeOf("function");
  });
});

describe("embedded schema", () => {
  // A path.ux bump or a local edit that renames a struct or changes a field type shows up
  // here. Struct names are permanent once files exist (see docs/plans/0001); field changes
  // are fine but deserve a look. Regenerate with UPDATE_GOLDEN=1.
  it("matches the checked-in golden copy", () => {
    const golden = path.join(import.meta.dirname, "golden", "schema.txt");
    const schema = currentSchema().replace(/\r\n/g, "\n");
    if (process.env.UPDATE_GOLDEN === "1" || !fs.existsSync(golden)) {
      fs.writeFileSync(golden, schema);
    }
    expect(schema).toBe(fs.readFileSync(golden, "utf8").replace(/\r\n/g, "\n"));
  });

  it("registers the app's structs under their permanent names", () => {
    const schema = currentSchema();
    for (const name of ["implicit.Document", "implicit.Material", "implicit.GroupStore", "implicit.GroupEntry", "implicit.RenderSettings"]) {
      expect(schema).toContain(name);
    }
    expect(nstructjs).toBeDefined();
  });
});
