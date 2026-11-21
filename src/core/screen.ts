import { simple, UIBase, KeyMap, HotKey } from "../pathux.js";

/** The app's screen. Undo/redo go through AppState so pending graph work settles first. */
export class AppScreen extends simple.SimpleScreen {
  constructor() {
    super();
    this.keymap = new KeyMap([
      new HotKey("Z", ["ctrl"], () => void window._appstate.undo()),
      new HotKey("Z", ["ctrl", "shift"], () => void window._appstate.redo()),
      new HotKey("Y", ["ctrl"], () => void window._appstate.redo()),
    ]);
  }

  static define() {
    return { tagname: "implicit-screen-x" };
  }
}
UIBase.register(AppScreen);
