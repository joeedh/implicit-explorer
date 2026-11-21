import { AppState } from "./core/app.js";

declare const nw: { Window: { get(): { show(): void } } } | undefined;

export function start() {
  const state = new AppState();
  window._appstate = state;
  state.start({
    useNativeToolTips: false,
    showPathsInToolTips: false,
  });

  if (typeof nw !== "undefined") {
    nw.Window.get().show();
  }
}
