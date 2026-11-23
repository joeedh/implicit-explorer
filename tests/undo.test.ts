import { describe, expect, it } from "vitest";
import { nodegraph } from "../src/pathux_core.js";
import { AddMaterialOp, DuplicateMaterialOp, RemoveMaterialOp } from "../src/core/ops/material_ops.js";
import { ImpSetMaterial, ImpSphere } from "../src/graph/nodes/index.js";
import { makeEnv, run, setPath, type FakeState } from "./tool_env.js";

/** What the sequence below changes, read from the live document. */
function summary(state: FakeState) {
  const g = state.document.implicitGraph;
  const set = g.nodes.find((n) => n instanceof ImpSetMaterial);
  return {
    nodes: g.nodes.length,
    names: state.document.materials.map((m) => `${m.id}:${m.name}`),
    material: set?.props.material.getValue(),
  };
}

describe("undo across snapshots", () => {
  it("undoes and redoes older edits against the live document", async () => {
    const env = makeEnv();
    const { state } = env;
    const g = state.document.implicitGraph;
    const set = new ImpSetMaterial();
    g.add(set);

    const states = [summary(state)];
    const add = new nodegraph.AddNodeOp();
    add.inputs.graphPath.setValue("document.implicitGraph");
    add.inputs.nodeType.setValue("ImpSphere");
    await run(env, add);
    states.push(summary(state));
    expect(state.document.implicitGraph.nodes.filter((n) => n instanceof ImpSphere).length).toBe(2);

    await setPath(env, "document.materials[1].name", "Renamed");
    states.push(summary(state));
    await setPath(env, `document.implicitGraph.nodes[${JSON.stringify(set.id)}].props['material'].value`, 7);
    states.push(summary(state));
    await run(env, new AddMaterialOp());
    states.push(summary(state));

    for (let i = states.length - 2; i >= 0; i--) {
      await state.toolstack.undo();
      expect(summary(state), `after undoing to step ${i}`).toEqual(states[i]);
    }
    for (let i = 1; i < states.length; i++) {
      await state.toolstack.redo();
      expect(summary(state), `after redoing to step ${i}`).toEqual(states[i]);
    }
  });

  it("renames the material it named, whichever is active when it's undone", async () => {
    const env = makeEnv();
    const { state } = env;
    await run(env, new AddMaterialOp());
    const names = () => state.document.materials.map((m) => m.name);
    expect(names()).toEqual(["Default", "Material"]);
    state.document.activeMaterialId = 1;
    await setPath(env, "document.materials[1].name", "Renamed");
    state.document.activeMaterialId = 2;
    await state.toolstack.undo();
    expect(names()).toEqual(["Default", "Material"]);
    await state.toolstack.redo();
    expect(names()).toEqual(["Renamed", "Material"]);
  });

  it("redoes onto the material the first run acted on", async () => {
    const env = makeEnv();
    const { state } = env;
    await run(env, new AddMaterialOp());
    await run(env, new AddMaterialOp());
    const ids = () => state.document.materials.map((m) => m.id);
    state.document.activeMaterialId = 2;
    await run(env, new RemoveMaterialOp());
    expect(ids()).toEqual([1, 3]);
    await state.toolstack.undo();
    state.document.activeMaterialId = 1;
    await state.toolstack.redo();
    expect(ids()).toEqual([1, 3]);

    state.document.activeMaterialId = 3;
    await run(env, new DuplicateMaterialOp());
    expect(ids()).toEqual([1, 3, 4]);
    await state.toolstack.undo();
    state.document.activeMaterialId = 1;
    await state.toolstack.redo();
    expect(state.document.materials.map((m) => m.name)).toEqual(["Default", "Material 2", "Material 3"]);
  });

  it("refuses to remove the last material", async () => {
    const env = makeEnv();
    await expect(run(env, new RemoveMaterialOp())).rejects.toThrow("at least one material");
    expect(env.state.document.materials.length).toBe(1);
  });
});
