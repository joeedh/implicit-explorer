import { simple, UIBase, type ScreenArea, type Screen } from "../pathux.js";
import { AppContext } from "./context.js";
import { Document } from "./document/document.js";
import { installFiles } from "./file/app_files.js";
import { FILE_EXT, FILE_MAGIC, readFile, writeFile, type FileContents } from "./file/file_format.js";
import type { FileIO } from "./file/file_io.js";
import { dropExtraMenuBars, registerMenus } from "./menus.js";
import { AppScreen, makeKeyMap } from "./screen.js";
import { RenderEditor } from "../editors/render_editor/render_editor.js";
import { ImplicitEditor } from "../editors/implicit_editor/implicit_editor.js";
import { ShaderEditor } from "../editors/shader_editor/shader_editor.js";

export type DocumentListener = (doc: Document) => void;

/** How a document was opened. */
export interface OpenedEvent {
  /** Whether cameras go back to where a new document starts them. */
  resetCameras: boolean;
}

/** How long a file operation waits for running edits. */
const QUIET_MS = 5000;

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
  private openedListeners = new Set<(e: OpenedEvent) => void>();
  /** New, Open, Save and the question about unsaved changes. */
  files!: FileIO;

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

  /** Called after another document was opened into the same screen, for what undo leaves alone. */
  onOpened(cb: (e: OpenedEvent) => void): () => void {
    this.openedListeners.add(cb);
    return () => this.openedListeners.delete(cb);
  }

  override start(args: Parameters<simple.AppState["start"]>[0]) {
    registerMenus(this);
    super.start(args);
    this.files = installFiles(this);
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

  /** Resolves once no undo, tool or group save is pending; rejects if that takes too long. */
  async quiet() {
    const until = performance.now() + QUIET_MS;
    const late = () => new Error("An edit is still running. Finish it first");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(late()), QUIET_MS);
    });
    try {
      const pending = () => this.toolstack.locked || this.toolstack.lockQueueLength > 0 || [...this.settleSources].some((s) => s() !== undefined);
      do {
        await Promise.race([this.settle().then(() => this.toolstack.idle()), timeout]);
        if (performance.now() > until) {
          throw late();
        }
      } while (pending());
    } finally {
      clearTimeout(timer);
    }
  }

  serialize(): Uint8Array {
    return writeFile({ document: this.document, screen: this.screen });
  }

  parse(data: Uint8Array): FileContents {
    return readFile(data);
  }

  /** Swaps in a document, whose groups are resolved, and the screen that came with it. */
  install(contents: FileContents, resetCameras: boolean) {
    this.toolstack.reset();
    // document first, so editors restored with the screen bind to it on their first update
    this.setDocument(contents.document!);
    if (contents.screen !== undefined) {
      this.installScreen(contents.screen as Screen);
    } else {
      for (const cb of this.openedListeners) {
        cb({ resetCameras });
      }
    }
  }

  /**
   * Swap in a new Document. Group instances are bound before anyone sees it, so a
   * following undo can't hit a GroupNode whose definition is still loading.
   */
  async replaceDocument(doc: Document) {
    await doc.resolveGroups();
    this.setDocument(doc);
  }

  private setDocument(doc: Document) {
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
    void this.files.newFile();
  }

  override saveFile() {
    return Promise.resolve(this.serialize());
  }

  override async loadFile(data: unknown) {
    const bytes = typeof data === "string" ? new TextEncoder().encode(data) : (data as ArrayBuffer | ArrayBufferView);
    const contents = readFile<Screen>(bytes);
    if (!contents.document) {
      throw new Error("file has no document block");
    }
    await contents.document.resolveGroups();
    await this.quiet();
    this.install(contents, false);
    return contents;
  }

  /** Swap in a screen read from a file (sequence from path.ux example/core/app.ts loadFile). */
  private installScreen(screen: Screen) {
    screen.ctx = this.ctx as unknown as typeof screen.ctx;
    const mouse = this.dropScreen();
    this.keepMouse(screen, mouse);
    screen.keymap = makeKeyMap();
    // reading a screen from a file detaches its style sheet, which has the scrollbars' colors
    if (!screen.globalCSS.isConnected) {
      screen.shadow.prepend(screen.globalCSS);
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

    dropExtraMenuBars(screen);
    this.ensureMenuBar();
    screen.completeSetCSS();
    screen.completeUpdate();
  }

  /**
   * Default layout: render canvas on the left, implicit graph upper right, shader graph
   * lower right. The screen is laid out before the first cut, because splitArea copies
   * the area it divides and a copy made before layout has no size to divide.
   */
  override makeScreen() {
    const mouse = this.dropScreen();

    const screen = UIBase.createElement(AppScreen.define().tagname) as Screen;
    this.keepMouse(screen, mouse);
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
    this.ensureMenuBar();
  }

  /** A new screen would take the mouse to be at 0, 0 until it moves, and show a tooltip there. */
  private keepMouse(screen: Screen, mouse: readonly number[]) {
    screen.mpos[0] = mouse[0];
    screen.mpos[1] = mouse[1];
  }

  /**
   * Takes the current screen away, with the popups and tooltips that aren't part of it.
   * Returns where the mouse was.
   */
  private dropScreen(): readonly number[] {
    const screen = this.screen;
    if (screen === undefined) {
      return [-1, -1];
    }
    for (const popup of [...screen._popups]) {
      const p = popup as unknown as { end?(): void; remove(): void };
      if (p.end !== undefined) {
        p.end();
      }
      p.remove();
    }
    screen.unlisten();
    screen.remove();
    return screen.mpos;
  }
}
