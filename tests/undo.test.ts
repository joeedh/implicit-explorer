import { beforeAll, describe, expect, it } from "vitest";
import { DataAPI, DataPathSetOp, ToolStack, nodegraph } from "../src/pathux_core.js";
import { Context, makeDerivedOverlay } from "../extern/path.ux/scripts/path-controller/controller/context.js";
import { AppContext } from "../src/core/context.js";
import { AddMaterialOp } from "../src/core/ops/material_ops.js";
import { Document } from "../src/core/document/document.js";
import { ImpSetMaterial, ImpSphere } from "../src/graph/nodes/index.js";

/** The parts of AppState that tools reach through the context. */
class FakeState {
  document = Document.create();
  api!: DataAPI;
  toolstack!: ToolStack;

  async replaceDocument(doc: Document) {
    await doc.resolveGroups();
    this.document = doc;
  }
}

interface Env {
  state: FakeState;
  ctx: ContextLike;
}

type ContextLike = Parameters<ToolStack["execTool"]>[0];

/** Wraps AppContext the way simple.AppState does, without a screen. */
function makeEnv(): Env {
  const state = new FakeState();
  (globalThis as unknown as { window: { _appstate: FakeState } }).window._appstate = state;

  const Derived = makeDerivedOverlay(AppContext as never) as unknown as new (s: FakeState) => object;
  class Overlay extends Derived {
    get api() {
      return state.api;
    }
    get toolstack() {
      return state.toolstack;
    }
    /** Graph views supply this; graph ops call it. */
    get selectNodes() {
      return () => {};
    }
  }
  Context.register(Overlay as never);
  class TestContext extends Context {
    constructor(s: FakeState) {
      super(s as never);
      this.pushOverlay(new Overlay(s) as never);
    }
  }

  const api = new DataAPI();
  const root = api.mapStruct(TestContext as never, true);
  AppContext.defineAPI(api, root);
  api.setRoot(root);
  state.api = api;
  const ctx = new TestContext(state) as unknown as ContextLike;
  state.toolstack = new ToolStack(ctx as never);
  return { state, ctx };
}

async function setPath(env: Env, path: string, value: unknown) {
  const op = DataPathSetOp.create(env.ctx as never, path, value as never, 1);
  if (op === undefined || op === null) {
    throw new Error(`no op for ${path}`);
  }
  await env.state.toolstack.execTool(env.ctx, op as never);
}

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

beforeAll(() => {
  (globalThis as unknown as { window: unknown }).window ??= globalThis;
});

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
    await state.toolstack.execTool(env.ctx, add as never);
    states.push(summary(state));
    expect(state.document.implicitGraph.nodes.filter((n) => n instanceof ImpSphere).length).toBe(2);

    await setPath(env, "document.materials[1].name", "Renamed");
    states.push(summary(state));
    await setPath(env, `document.implicitGraph.nodes[${JSON.stringify(set.id)}].props['material'].value`, 7);
    states.push(summary(state));
    await state.toolstack.execTool(env.ctx, new AddMaterialOp() as never);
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
});
