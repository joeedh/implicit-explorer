import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { nodegraph } from "../src/pathux_core.js";
import type { Document } from "../src/core/document/document.js";
import { RenderMode } from "../src/core/document/render_enums.js";
import { readFile, writeFile } from "../src/core/file/file_format.js";
import { compileDocument } from "../src/graph/codegen/index.js";
import { SAMPLES } from "../src/samples/list.js";
import { buildSample } from "../src/samples/scenes.js";
import { params } from "./helpers.js";

async function load(dir: string, name: string) {
  const contents = readFile(fs.readFileSync(new URL(`../${dir}/${name}.implicit`, import.meta.url)));
  await contents.document!.resolveGroups();
  return contents;
}

function nodes(doc: Document): nodegraph.Node[] {
  return [...doc.rootGraphs()].flatMap(([g]) => [...g.nodes]);
}

describe("samples", () => {
  it.each(SAMPLES.map((s) => s.name))("%s is up to date, and compiles without messages", async (name) => {
    const file = await load("samples", name);
    const scene = compileDocument(file.document!);
    expect(scene.messages).toEqual([]);

    // what the builder makes; on failure, run node tools/make_samples.mjs
    const built = compileDocument(await buildSample(name));
    expect(scene.hash).toBe(built.hash);
    expect([...params(scene)]).toEqual([...params(built)]);
  });

  it.each(SAMPLES.map((s) => s.name))("%s has no layout of its own, and no nodes on top of each other", async (name) => {
    const file = await load("samples", name);
    expect(file.screen).toBeUndefined();
    for (const [graph] of file.document!.rootGraphs()) {
      const places = graph.nodes.map((n) => `${n.pos[0]},${n.pos[1]}`);
      expect(new Set(places).size).toBe(places.length);
    }
  });

  it("builds the same bytes every time", async () => {
    const write = async () => writeFile({ document: await buildSample("groups") });
    expect(await write()).toEqual(await write());
  });

  it("lists exactly the files there are", () => {
    const files = fs.readdirSync(new URL("../samples/", import.meta.url)).sort();
    expect(files).toEqual(SAMPLES.map((s) => `${s.name}.implicit`).sort());
  });
});

/* Files as version 0.1.0 wrote them, never regenerated: what a user's old files look like. */
describe("old files", () => {
  it.each(["gyroid", "materials", "room", "groups"])("%s still loads and compiles", async (name) => {
    const { document } = await load("tests/fixtures", name);
    expect(compileDocument(document!).messages).toEqual([]);
  });

  it("keep their values", async () => {
    const { document: room } = await load("tests/fixtures", "room");
    expect(room!.renderSettings.mode).toBe(RenderMode.PATH_TRACE);
    expect(room!.renderSettings.targetSamples).toBe(512);
    expect(room!.materials.map((m) => m.name)).toEqual(["Plaster", "Orange wall", "Blue wall", "Metal", "Ceiling"]);

    const { document: groups } = await load("tests/fixtures", "groups");
    const instances = nodes(groups!).filter((n) => n instanceof nodegraph.GroupNode);
    expect(instances.length).toBe(3);
    expect(instances.map((n) => Number(n.inputs.cap.defaultProp.getValue()).toFixed(2))).toEqual(["0.62", "0.42", "0.30"]);

    // inside an instance, only what was overridden differs from the definition
    const materials = instances.map((n) => n.subgraph.nodes.map((m) => m.props.material?.getValue()).filter((v) => v !== undefined));
    expect(materials).toEqual([
      [1, 2],
      [1, 3],
      [1, 2],
    ]);
  });
});
