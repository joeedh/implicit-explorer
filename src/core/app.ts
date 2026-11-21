import { simple, UIBase, type ScreenArea, type Screen } from "../pathux.js";
import { AppContext } from "./context.js";
import { RenderEditor } from "../editors/render_editor/render_editor.js";
import { ImplicitEditor } from "../editors/implicit_editor/implicit_editor.js";
import { ShaderEditor } from "../editors/shader_editor/shader_editor.js";

/**
 * Application state. Phase 1 only builds the default screen; file I/O, the document and
 * snapshot undo arrive in phase 2 (see docs/plans/0001-initial-architecture.md).
 */
export class AppState extends simple.AppState {
  constructor() {
    super(AppContext);
    this.fileMagic = "IMPX";
    this.fileExt = "implicit";
  }

  /**
   * Default layout: render canvas on the left, implicit graph upper right, shader graph
   * lower right. The screen is laid out before the first cut, because splitArea copies
   * the area it divides and a copy made before layout has no size to divide.
   */
  override makeScreen() {
    if (this.screen) {
      this.screen.unlisten();
      this.screen.remove();
    }

    const screen = UIBase.createElement("simple-screen-x") as Screen;
    this.screen = screen;
    screen.ctx = this.ctx as unknown as typeof screen.ctx;

    const root = screen.newScreenArea() as ScreenArea;
    root.switchEditor(RenderEditor, { deleteExisting: true });
    screen.add(root);

    screen.solveAreaConstraints();
    screen.regenBorders();

    document.body.appendChild(screen);
    screen.update();
    screen.setCSS();
    screen.listen();

    const right = screen.splitArea(root, 0.55, false) as ScreenArea;
    const lowerRight = screen.splitArea(right, 0.5, true) as ScreenArea;
    right.switchEditor(ImplicitEditor, { deleteExisting: true });
    lowerRight.switchEditor(ShaderEditor, { deleteExisting: true });

    screen.solveAreaConstraints();
    screen.regenBorders();
    screen.completeSetCSS();
    screen.completeUpdate();
  }
}
