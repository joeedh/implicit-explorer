import { AppState } from "./core/app.js";
import "./core/ops/material_ops.js";
import { applyTheme } from "./theme/theme.js";
import { makeDarkIconSheet } from "./theme/icons.js";

declare const nw: { Window: { get(): { show(): void } } } | undefined;

export async function start() {
  applyTheme();

  // canvas-drawn icons (tab bars) copy from this image once; it must be decoded first
  const iconsheet = makeDarkIconSheet();
  await iconsheet.decode();

  const state = new AppState();
  window._appstate = state;
  state.start({
    iconsheet,
    useNativeToolTips: false,
    showPathsInToolTips: false,
  });

  if (typeof nw !== "undefined") {
    nw.Window.get().show();
  }
}
