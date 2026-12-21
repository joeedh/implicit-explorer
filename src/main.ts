import { AppState } from "./core/app.js";
import { SceneTool } from "./core/scene_tool.js";
import { openSample } from "./core/file/app_files.js";
import "./core/ops/material_ops.js";
import { applyTheme } from "./theme/theme.js";
import { makeDarkIconSheet } from "./theme/icons.js";
import { compileDocument, PARAMS_DECL, writeParams } from "./graph/codegen/index.js";
import { getRenderer } from "./render/renderer.js";
import { nodegraph } from "./pathux_core.js";

declare const nw: { Window: { get(): { show(): void } } } | undefined;

export async function start() {
  applyTheme();

  // canvas-drawn icons (tab bars) copy from this image once; it must be decoded first
  const iconsheet = makeDarkIconSheet();
  await iconsheet.decode();

  const state = new AppState();
  window._appstate = state;
  // for driving and inspecting the app over CDP (see docs/debugging.md)
  (window as unknown as { _debug: unknown })._debug = {
    compileDocument,
    writeParams,
    PARAMS_DECL,
    renderer: getRenderer,
    renderStats: () => getRenderer().stats(),
    kickRender: () => getRenderer().kick(),
    gpuDevice: () => getRenderer().device(),
    nodeClass: (typeName: string) => nodegraph.getNodeClass(typeName),
    openSample: (name: string) => openSample(state.files, name),
    // for tools/scene.mjs
    scene: new SceneTool(state),
  };
  state.start({
    iconsheet,
    useNativeToolTips: false,
    // the app has its own, see core/file/app_files.ts
    registerSaveOpenOps: false,
    showPathsInToolTips: false,
  });

  if (typeof nw !== "undefined") {
    nw.Window.get().show();
  }
}
