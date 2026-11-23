import { DataAPI, DataPathSetOp, ToolStack } from "../src/pathux_core.js";
import { Context, makeDerivedOverlay } from "../extern/path.ux/scripts/path-controller/controller/context.js";
import { AppContext } from "../src/core/context.js";
import { Document } from "../src/core/document/document.js";

/** The parts of AppState that tools reach through the context. */
export class FakeState {
  document = Document.create();
  api!: DataAPI;
  toolstack!: ToolStack;

  async replaceDocument(doc: Document) {
    await doc.resolveGroups();
    this.document = doc;
  }
}

export interface Env {
  state: FakeState;
  ctx: ContextLike;
}

type ContextLike = Parameters<ToolStack["execTool"]>[0];

/** Wraps AppContext the way simple.AppState does, without a screen. */
export function makeEnv(): Env {
  const state = new FakeState();
  (globalThis as unknown as { window: unknown }).window ??= globalThis;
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

export async function setPath(env: Env, path: string, value: unknown) {
  const op = DataPathSetOp.create(env.ctx as never, path, value as never, 1);
  if (op === undefined || op === null) {
    throw new Error(`no op for ${path}`);
  }
  await env.state.toolstack.execTool(env.ctx, op as never);
}

export async function run(env: Env, op: unknown) {
  await env.state.toolstack.execTool(env.ctx, op as never);
}
