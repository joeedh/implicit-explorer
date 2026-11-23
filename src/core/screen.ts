import { simple, UIBase, KeyMap, HotKey } from "../pathux.js";

/** The app's own keys. Undo and redo go through AppState so pending graph work settles first. */
export function makeKeyMap(): KeyMap {
  return new KeyMap([
    new HotKey("Z", ["ctrl"], () => void window._appstate.undo()),
    new HotKey("Z", ["ctrl", "shift"], () => void window._appstate.redo()),
    new HotKey("Y", ["ctrl"], () => void window._appstate.redo()),
  ]);
}

/**
 * The app's screen. Files save it as a plain path.ux Screen, which is what loading one gives,
 * so whatever it needs has to be set on loaded screens too (AppState.installScreen).
 */
export class AppScreen extends simple.SimpleScreen {
  constructor() {
    super();
    this.keymap = makeKeyMap();
  }

  static define() {
    return { tagname: "implicit-screen-x" };
  }
}
UIBase.register(AppScreen);
