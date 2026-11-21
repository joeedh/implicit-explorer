import { simple, UIBase, type ScreenArea, type Screen } from "../pathux.js";
import { AppContext } from "./context.js";
import { Document } from "./document/document.js";
import { FILE_EXT, FILE_MAGIC, readFile, writeFile } from "./file/file_format.js";
import { AppScreen } from "./screen.js";
import { RenderEditor } from "../editors/render_editor/render_editor.js";
import { ImplicitEditor } from "../editors/implicit_editor/implicit_editor.js";
import { ShaderEditor } from "../editors/shader_editor/shader_editor.js";

export type DocumentListener = (doc: Document) => void;

/** Something whose async work must finish before undo/redo, e.g. a node view's group resolve. */
export type SettleSource = () => Promise<void> | undefined;

/**
 * Application state: the open Document, the screen, and file/undo plumbing.
 * See docs/plans/0001-initial-architecture.md (File format, Undo).
 */
export class AppState extends simple.AppState {
  document: Document = Document.create();

  private documentListeners = new Set<DocumentListener>();
  private graphListeners = new Set<() => void>();
  private settleSources = new Set<SettleSource>();

  constructor() {
    super(AppContext, AppScreen as unknown as typeof Screen);
    this.fileMagic = FILE_MAGIC;
    this.fileExt = FILE_EXT;
  }

  /** Called with the new Document whenever it is replaced (new file, load, undo). */
  onDocumentReplaced(cb: DocumentListener): () => void {
    this.documentListeners.add(cb);
    return () => this.documentListeners.delete(cb);
  }

  /**
   * Called after a tool changes a node's sockets in place (an expression's spec, say), so
   * node views rebuild their frames. Replacing the document doesn't call this.
   */
  onGraphChanged(cb: () => void): () => void {
    this.graphListeners.add(cb);
    return () => this.graphListeners.delete(cb);
  }

  graphChanged() {
    for (const cb of this.graphListeners) {
      cb();
    }
  }

  addSettleSource(src: SettleSource): () => void {
    this.settleSources.add(src);
    return () => this.settleSources.delete(src);
  }

  /** Wait for pending async graph work (group resolves and saves). */
  async settle() {
    await Promise.all([...this.settleSources].map((s) => s()));
  }

  /**
   * Swap in a new Document. Group instances are bound before anyone sees it, so a
   * following undo can't hit a GroupNode whose definition is still loading.
   */
  async replaceDocument(doc: Document) {
    await doc.resolveGroups();
    this.document = doc;
    for (const cb of this.documentListeners) {
      cb(doc);
    }
    window.redraw_all?.();
  }

  async undo() {
    await this.settle();
    await this.toolstack.undo();
  }

  async redo() {
    await this.settle();
    await this.toolstack.redo();
  }

  override createNewFile() {
    this.toolstack.reset();
    this.makeScreen();
    void this.replaceDocument(Document.create());
  }

  override saveFile() {
    return Promise.resolve(writeFile({ document: this.document, screen: this.screen }));
  }

  override async loadFile(data: unknown) {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : (data as ArrayBuffer | ArrayBufferView);
    const contents = readFile<Screen>(bytes);
    if (!contents.document) {
      throw new Error("file has no document block");
    }

    this.toolstack.reset();
    // document first, so editors restored with the screen bind to it on their first update
    await this.replaceDocument(contents.document);
    if (contents.screen) {
      this.installScreen(contents.screen);
    }
    return contents;
  }

  /** Swap in a screen read from a file (sequence from path.ux example/core/app.ts loadFile). */
  private installScreen(screen: Screen) {
    screen.ctx = this.ctx as unknown as typeof screen.ctx;

    if (this.screen) {
      this.screen.unlisten();
      this.screen.remove();
    }
    this.screen = screen;

    document.body.appendChild(screen);
    screen.checkInit();
    screen.listen();
    screen.update();
    screen.setCSS();
    screen.on_resize(screen.size, [window.innerWidth, window.innerHeight]);

    for (const sarea of screen.sareas) {
      for (const area of sarea.editors) {
        area.on_fileload(area === sarea.area);
      }
    }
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

    const screen = UIBase.createElement(AppScreen.define().tagname) as Screen;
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
