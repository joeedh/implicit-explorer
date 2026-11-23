import { Document } from "../document/document.js";
import { FILE_VERSION, formatVersion, versionToInt } from "../version.js";
import { FILE_EXT, type FileContents } from "./file_format.js";
import { snapshotDocument } from "./snapshot.js";

/** What a question about unsaved changes can be answered with. */
export type UnsavedAnswer = "save" | "discard" | "cancel";

/** The dialogs and the disk. Paths are whatever the host makes of them. */
export interface FileHost {
  /** Asks for a file to open; undefined if it's cancelled. */
  chooseOpen(): Promise<string | undefined>;
  /** Asks where to save; undefined if it's cancelled. */
  chooseSave(name: string): Promise<string | undefined>;
  read(path: string): Promise<Uint8Array>;
  write(path: string, data: Uint8Array): Promise<void>;
  exists(path: string): boolean;
  /** The last part of a path. */
  baseName(path: string): string;
  askUnsaved(name: string): Promise<UnsavedAnswer>;
  askOverwrite(name: string): Promise<boolean>;
  /** Asks whether to close although the document can't be checked or saved. */
  askCloseAnyway(reason: string): Promise<boolean>;
  /** Keeps input from the app until the returned function is called. */
  block(onCancel: () => void): () => void;
  notify(message: string): void;
  reportError(message: string): void;
  showName(name: string): void;
}

/** What file operations need from the app. */
export interface FileApp {
  readonly document: Document;
  /** Resolves once no undo, tool or group save is pending. */
  quiet(): Promise<void>;
  serialize(): Uint8Array;
  parse(data: Uint8Array): FileContents;
  /** Swaps the document, and the screen if there is one, without waiting for anything. */
  install(contents: FileContents, resetCameras: boolean): void;
}

/** Thrown through an operation when the user cancels it while it waits. */
class Cancelled extends Error {}

const UNTITLED = "Untitled";

/**
 * New, Open, Save and what they ask about unsaved changes. They are plain functions and not
 * ToolOps, which would hold the tool stack while waiting for a dialog. One runs at a time.
 * Design: docs/plans/0006-polish.md (Files).
 */
export class FileIO {
  /** Where Save writes; undefined for a document that hasn't been saved. */
  path: string | undefined;

  /** What the document is called until it has a path. */
  private untitledName = UNTITLED;
  private baseline: Uint8Array;
  private running = false;
  private cancel: (() => void) | undefined;
  private cancelled: Promise<never> | undefined;

  constructor(
    private readonly app: FileApp,
    private readonly host: FileHost
  ) {
    this.baseline = FileIO.key(app.document);
  }

  /** The document's bytes without its view settings, to tell whether it changed. */
  private static key(doc: Document): Uint8Array {
    const active = doc.activeMaterialId;
    doc.activeMaterialId = 0;
    try {
      return snapshotDocument(doc);
    } finally {
      doc.activeMaterialId = active;
    }
  }

  get name(): string {
    return this.path !== undefined ? this.host.baseName(this.path) : this.untitledName;
  }

  get busy(): boolean {
    return this.running;
  }

  /** Whether there are changes that the last save, open or new doesn't have. */
  get dirty(): boolean {
    const now = FileIO.key(this.app.document);
    return now.length !== this.baseline.length || now.some((b, i) => b !== this.baseline[i]);
  }

  newFile(): Promise<boolean> {
    return this.run("make a new document", async () => {
      if (!(await this.mayDiscard())) {
        return false;
      }
      await this.install({ version: FILE_VERSION, document: Document.create() }, { resetCameras: true });
      return true;
    });
  }

  /** Opens a file, which it asks for unless it's given. */
  open(path?: string): Promise<boolean> {
    return this.run("open the file", async () => {
      if (!(await this.mayDiscard())) {
        return false;
      }
      const from = path ?? (await this.wait(this.host.chooseOpen()));
      if (from === undefined) {
        return false;
      }
      const contents = this.app.parse(await this.wait(this.host.read(from)));
      const newer = versionToInt(contents.version) > versionToInt(FILE_VERSION);
      const name = this.host.baseName(from);
      await this.install(contents, newer ? { name: this.stem(name) } : { path: from });
      if (newer) {
        this.host.notify(
          `${name} was saved by a newer version (${formatVersion(contents.version)}). It's open as a copy, because saving over it could lose data`
        );
      }
      return true;
    });
  }

  /** Opens a document that's no file of the user's, so that Save asks for one. */
  openCopy(name: string, read: () => Promise<Uint8Array>): Promise<boolean> {
    return this.run(`open ${name}`, async () => {
      if (!(await this.mayDiscard())) {
        return false;
      }
      const contents = this.app.parse(await this.wait(read()));
      await this.install({ ...contents, screen: undefined }, { name, resetCameras: true });
      return true;
    });
  }

  save(): Promise<boolean> {
    return this.run("save the file", () => this.saveInner(this.path));
  }

  saveAs(): Promise<boolean> {
    return this.run("save the file", () => this.saveInner(undefined));
  }

  /** Whether the window may close. Asks about unsaved changes, and offers a way out of failures. */
  async mayClose(): Promise<boolean> {
    if (this.running) {
      return this.host.askCloseAnyway("Something is still being opened or saved.");
    }
    let ok = false;
    let failed: string | undefined;
    await this.run("close", async () => {
      try {
        ok = await this.mayDiscard();
      } catch (e) {
        if (e instanceof Cancelled) {
          throw e;
        }
        failed = (e as Error).message;
      }
      return ok;
    });
    return ok || (failed !== undefined && this.host.askCloseAnyway(failed));
  }

  /** Runs one operation, if none is running. Failures are reported and give false. */
  private async run(what: string, op: () => Promise<boolean>): Promise<boolean> {
    if (this.running) {
      return false;
    }
    this.running = true;
    this.cancelled = new Promise((_, reject) => {
      this.cancel = () => reject(new Cancelled());
    });
    // nothing may be waiting for it when it's rejected
    this.cancelled.catch(() => {});
    const release = this.host.block(() => this.cancel?.());
    let error: unknown;
    try {
      return await op();
    } catch (e) {
      error = e;
      return false;
    } finally {
      release();
      this.cancel = this.cancelled = undefined;
      this.running = false;
      if (error !== undefined && !(error instanceof Cancelled)) {
        console.error(error);
        this.host.reportError(`Couldn't ${what}: ${(error as Error).message ?? String(error)}`);
      }
    }
  }

  /** Waits for something that the user may give up on. */
  private wait<T>(p: Promise<T>): Promise<T> {
    return Promise.race([p, this.cancelled!]);
  }

  /** Whether the document may be replaced, after saving it if that's the answer. */
  private async mayDiscard(): Promise<boolean> {
    await this.wait(this.app.quiet());
    if (!this.dirty) {
      return true;
    }
    const answer = await this.wait(this.host.askUnsaved(this.name));
    return answer === "discard" || (answer === "save" && (await this.saveInner(this.path)));
  }

  private async saveInner(path: string | undefined): Promise<boolean> {
    const to = path ?? (await this.choosePath());
    if (to === undefined) {
      return false;
    }
    await this.wait(this.app.quiet());
    const baseline = FileIO.key(this.app.document);
    // not cancellable: a half finished write has to run its course
    await this.host.write(to, this.app.serialize());
    this.path = to;
    this.baseline = baseline;
    this.host.showName(this.name);
    this.host.notify(`Saved ${this.name}`);
    return true;
  }

  private async choosePath(): Promise<string | undefined> {
    const ext = `.${FILE_EXT}`;
    const chosen = await this.wait(this.host.chooseSave(this.stem(this.name) + ext));
    if (chosen === undefined || chosen.toLowerCase().endsWith(ext)) {
      return chosen;
    }
    // the dialog's own question was about the name without the extension
    const path = chosen + ext;
    if (this.host.exists(path) && !(await this.wait(this.host.askOverwrite(this.host.baseName(path))))) {
      return undefined;
    }
    return path;
  }

  private stem(name: string): string {
    return name.toLowerCase().endsWith(`.${FILE_EXT}`) ? name.slice(0, -FILE_EXT.length - 1) : name;
  }

  private async install(contents: FileContents, opts: { path?: string; name?: string; resetCameras?: boolean }) {
    const doc = contents.document;
    if (doc === undefined) {
      throw new Error("it has no document in it");
    }
    await this.wait(doc.resolveGroups());
    await this.wait(this.app.quiet());
    this.app.install(contents, opts.resetCameras ?? false);
    this.path = opts.path;
    this.untitledName = opts.name ?? UNTITLED;
    this.baseline = FileIO.key(doc);
    this.host.showName(this.name);
  }
}
