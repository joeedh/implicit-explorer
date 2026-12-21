import { beforeEach, describe, expect, it, vi } from "vitest";
import { nodegraph } from "../src/pathux_core.js";
import { Document } from "../src/core/document/document.js";
import { FileIO, type FileApp, type FileHost, type ShowRequest, type UnsavedAnswer } from "../src/core/file/file_io.js";
import { readFile, writeFile, type FileContents } from "../src/core/file/file_format.js";

class TestHost implements FileHost {
  disk = new Map<string, Uint8Array>();
  log: string[] = [];
  openPath: string | undefined;
  savePath: string | undefined;
  answer: UnsavedAnswer = "cancel";
  overwrite = false;
  closeAnyway = false;
  writeError: string | undefined;
  blocked = 0;
  onCancel: () => void = () => {};
  name = "";
  /** Runs while a dialog is open. */
  during: () => unknown = () => {};

  async chooseOpen() {
    this.log.push("chooseOpen");
    await this.during();
    return this.openPath;
  }
  async chooseSave(name: string) {
    this.log.push(`chooseSave ${name}`);
    await this.during();
    return this.savePath;
  }
  read(path: string) {
    const d = this.disk.get(path);
    return d !== undefined ? Promise.resolve(d) : Promise.reject(new Error("no such file"));
  }
  write(path: string, data: Uint8Array) {
    if (this.writeError !== undefined) {
      return Promise.reject(new Error(this.writeError));
    }
    this.disk.set(path, data);
    return Promise.resolve();
  }
  exists(path: string) {
    return this.disk.has(path);
  }
  baseName(path: string) {
    return path.slice(path.lastIndexOf("/") + 1);
  }
  askUnsaved(name: string) {
    this.log.push(`askUnsaved ${name}`);
    return Promise.resolve(this.answer);
  }
  askOverwrite(name: string) {
    this.log.push(`askOverwrite ${name}`);
    return Promise.resolve(this.overwrite);
  }
  askCloseAnyway(reason: string) {
    this.log.push(`askCloseAnyway ${reason}`);
    return Promise.resolve(this.closeAnyway);
  }
  block(onCancel: () => void) {
    this.blocked++;
    this.onCancel = onCancel;
    return () => void this.blocked--;
  }
  notify(message: string) {
    this.log.push(`notify ${message}`);
  }
  reportError(message: string) {
    this.log.push(`error ${message}`);
  }
  showName(name: string) {
    this.name = name;
  }
}

class TestApp implements FileApp {
  document = Document.create();
  installs: { screen: boolean; resetCameras: boolean }[] = [];
  quiet = () => Promise.resolve();
  serialize() {
    return writeFile({ document: this.document });
  }
  parse(data: Uint8Array) {
    return readFile(data);
  }
  install(c: FileContents, resetCameras: boolean) {
    this.document = c.document!;
    this.installs.push({ screen: c.screen !== undefined, resetCameras });
  }
}

let app: TestApp;
let host: TestHost;
let io: FileIO;
const quiet = vi.spyOn(console, "error").mockImplementation(() => {});

beforeEach(() => {
  app = new TestApp();
  host = new TestHost();
  io = new FileIO(app, host);
  quiet.mockClear();
});

const edit = () => void app.document.addMaterial("another");

describe("saving", () => {
  it("asks for a name once, then saves over it", async () => {
    host.savePath = "/a/thing.implicit";
    edit();
    expect(io.dirty).toBe(true);
    expect(await io.save()).toBe(true);
    expect(io.dirty).toBe(false);
    expect(host.name).toBe("thing.implicit");
    edit();
    expect(await io.save()).toBe(true);
    expect(host.log.filter((l) => l.startsWith("chooseSave"))).toEqual(["chooseSave Untitled.implicit"]);
    expect(readFile(host.disk.get("/a/thing.implicit")!).document!.materials).toHaveLength(3);
  });

  it("does nothing when the dialog is cancelled", async () => {
    edit();
    expect(await io.save()).toBe(false);
    expect(io.path).toBeUndefined();
    expect(io.dirty).toBe(true);
    expect(host.log).toEqual(["chooseSave Untitled.implicit"]);
  });

  it("stays dirty, with the old name, when writing fails", async () => {
    host.savePath = "/a/one.implicit";
    await io.save();
    edit();
    host.savePath = "/b/two.implicit";
    host.writeError = "disk full";
    expect(await io.saveAs()).toBe(false);
    expect(io.path).toBe("/a/one.implicit");
    expect(io.dirty).toBe(true);
    expect(host.log.at(-1)).toBe("error Couldn't save the file: disk full");
    expect(io.busy).toBe(false);
  });

  it("adds the extension, and asks before overwriting that", async () => {
    host.savePath = "/a/thing";
    expect(await io.save()).toBe(true);
    expect(io.path).toBe("/a/thing.implicit");
    expect(host.log.some((l) => l.startsWith("askOverwrite"))).toBe(false);
    expect(await io.saveAs()).toBe(false);
    expect(host.log.at(-1)).toBe("askOverwrite thing.implicit");
    host.overwrite = true;
    expect(await io.saveAs()).toBe(true);
  });

  it("counts an edit made while the file is written as unsaved", async () => {
    host.savePath = "/a/x.implicit";
    const write = host.write.bind(host);
    host.write = async (p, d) => {
      edit();
      await write(p, d);
    };
    await io.save();
    expect(io.dirty).toBe(true);
  });
});

describe("dirtiness", () => {
  it("ignores which material is shown", () => {
    const m = app.document.addMaterial("second");
    const io2 = new FileIO(app, host);
    app.document.activeMaterialId = m.id;
    expect(io2.dirty).toBe(false);
    expect(app.document.activeMaterialId).toBe(m.id);
    m.name = "renamed";
    expect(io2.dirty).toBe(true);
  });

  it("is gone after an edit is taken back", () => {
    const rs = app.document.renderSettings;
    rs.exposure += 1;
    expect(io.dirty).toBe(true);
    rs.exposure -= 1;
    expect(io.dirty).toBe(false);
  });
});

describe("replacing the document", () => {
  const other = () => {
    const doc = Document.create();
    doc.addMaterial("other");
    return writeFile({ document: doc });
  };

  it("opens a file", async () => {
    host.disk.set("/a/o.implicit", other());
    host.openPath = "/a/o.implicit";
    expect(await io.open()).toBe(true);
    expect(app.document.materials.map((m) => m.name)).toEqual(["Default", "other"]);
    expect(io.name).toBe("o.implicit");
    expect(io.dirty).toBe(false);
    expect(app.installs).toEqual([{ screen: false, resetCameras: false }]);
  });

  it("leaves everything alone when the file can't be read", async () => {
    const before = app.document;
    for (const bytes of [undefined, new Uint8Array(0), new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), other().slice(0, 300)]) {
      host.log = [];
      if (bytes !== undefined) {
        host.disk.set("/bad.implicit", bytes);
      }
      expect(await io.open("/bad.implicit")).toBe(false);
      expect(app.document).toBe(before);
      expect(app.installs).toEqual([]);
      expect(host.log.at(-1)).toMatch(/^error Couldn't open the file/);
      expect([io.busy, host.blocked, io.path]).toEqual([false, 0, undefined]);
    }
  });

  it("asks about unsaved changes, and goes by the answer", async () => {
    host.disk.set("/o.implicit", other());
    edit();
    const before = app.document;
    expect(await io.open("/o.implicit")).toBe(false);
    expect(app.document).toBe(before);
    expect(host.log).toEqual(["askUnsaved Untitled"]);

    // saving is cancelled, so opening is
    host.answer = "save";
    expect(await io.open("/o.implicit")).toBe(false);
    expect(await io.newFile()).toBe(false);
    expect(app.document).toBe(before);

    host.savePath = "/mine.implicit";
    host.writeError = "read-only";
    expect(await io.newFile()).toBe(false);
    expect(app.document).toBe(before);

    host.writeError = undefined;
    expect(await io.open("/o.implicit")).toBe(true);
    expect(readFile(host.disk.get("/mine.implicit")!).document!.materials).toHaveLength(2);
    expect(io.path).toBe("/o.implicit");

    edit();
    host.answer = "discard";
    expect(await io.newFile()).toBe(true);
    expect(io.path).toBeUndefined();
    expect(app.document.materials).toHaveLength(1);
    expect(app.installs.at(-1)).toEqual({ screen: false, resetCameras: true });
  });

  it("opens copies untitled, so that Save asks", async () => {
    expect(await io.openCopy("Tower", () => Promise.resolve(other()))).toBe(true);
    expect([io.path, io.name]).toEqual([undefined, "Tower"]);
    await io.save();
    expect(host.log.at(-1)).toBe("chooseSave Tower.implicit");
  });

  it("opens a newer version's file untitled, and says so", async () => {
    const bytes = other();
    // magic, then major as a short, minor and micro as bytes
    bytes[6] = 40;
    host.disk.set("/new.implicit", bytes);
    expect(await io.open("/new.implicit")).toBe(true);
    expect([io.path, io.name]).toEqual([undefined, "new"]);
    expect(host.log.at(-1)).toMatch(/^notify new.implicit was saved by a newer version/);
  });

  it("waits until the app is quiet, and fails if it never is", async () => {
    let calls = 0;
    app.quiet = () => {
      calls++;
      return Promise.reject(new Error("an edit is still running"));
    };
    expect(await io.newFile()).toBe(false);
    expect(calls).toBe(1);
    expect(host.log.at(-1)).toMatch(/an edit is still running/);
    expect(app.installs).toEqual([]);
  });
});

describe("showing a document from a tool", () => {
  /** A document from a scene; change what it holds with `make`. */
  const request = (make: (d: Document) => void = () => {}, more: Partial<ShowRequest> = {}): ShowRequest => {
    const d = Document.create();
    make(d);
    return { data: writeFile({ document: d }), name: "scene", key: "/s/scene.scene", named: [], force: false, ...more };
  };
  const settings = () => app.document.renderSettings;

  it("opens it untitled, clean and without a dialog", async () => {
    host.openPath = "/a.implicit";
    host.disk.set("/a.implicit", writeFile({ document: Document.create() }));
    await io.open();
    host.log = [];
    expect(await io.show(request())).toEqual({ shown: true, kept: [], overruled: [] });
    expect([io.path, io.name, io.dirty]).toEqual([undefined, "scene", false]);
    expect(host.log).toEqual([]);
  });

  it("moves the camera home the first time, and when the scene's home view changes", async () => {
    await io.show(request());
    await io.show(request());
    await io.show(request((d) => (d.renderSettings.homeDistance = 3)));
    await io.show(request((d) => (d.renderSettings.homeDistance = 3), { key: "/s/other.scene" }));
    expect(app.installs.map((i) => i.resetCameras)).toEqual([true, false, true, true]);
  });

  it("refuses to replace changes, unless it's forced", async () => {
    edit();
    const r = await io.show(request());
    expect(r).toEqual({ shown: false, reason: "Untitled has changes in the app that aren't saved", unsaved: true });
    expect(app.installs).toEqual([]);
    expect((await io.show(request(undefined, { force: true }))).shown).toBe(true);
    edit();
    expect((await io.show(request())).shown).toBe(false);
  });

  it("takes no notice of moved nodes, settings and undone edits in a document that came from here", async () => {
    await io.show(request());
    const graph = app.document.implicitGraph;
    graph.nodes[0].pos[0] += 50;
    const extra = new nodegraph.GroupNode();
    graph.add(extra);
    graph.remove(extra);
    settings().exposure = 2;
    expect(io.dirty).toBe(true);
    expect((await io.show(request(undefined, { key: "/s/other.scene" }))).shown).toBe(true);
  });

  it("takes no notice of a node that was deleted and brought back", async () => {
    await io.show(request());
    const graph = app.document.implicitGraph;
    const node = graph.nodes[0];
    const links = graph.nodes.flatMap((n) => Object.values(n.inputs).flatMap((s) => s.edges.map((e) => [e, s] as const))).filter(([a, b]) => a.owningNode === node || b.owningNode === node);
    graph.remove(node);
    expect((await io.show(request())).shown).toBe(false);
    graph.add(node);
    links.forEach(([a, b]) => graph.connect(a, b));
    expect(graph.nodes[0]).not.toBe(node);
    expect((await io.show(request())).shown).toBe(true);
  });

  it("protects settings once the document has a file", async () => {
    await io.show(request());
    host.savePath = "/mine.implicit";
    await io.saveAs();
    expect(io.path).toBe("/mine.implicit");
    settings().exposure = 2;
    expect((await io.show(request(undefined, { key: "/s/other.scene" }))).shown).toBe(false);
  });

  it("gives a scene its settings back after another was shown", async () => {
    await io.show(request());
    settings().exposure = 2;
    expect(await io.show(request(undefined, { key: "/s/other.scene" }))).toMatchObject({ kept: [] });
    expect(settings().exposure).toBe(0);
    expect(await io.show(request())).toMatchObject({ kept: ["exposure"] });
    expect(settings().exposure).toBe(2);
  });

  it("only trusts that while the document is still open", async () => {
    await io.show(request());
    await io.newFile();
    settings().exposure = 2;
    expect((await io.show(request())).shown).toBe(false);
  });

  it("keeps settings changed in the app that the text doesn't set", async () => {
    // 0.7 isn't the same number once it's been through a file
    const text = (d: Document) => (d.renderSettings.sunAngle = 0.7);
    await io.show(request(text));
    settings().mode = 1;
    settings().exposure = 2;
    settings().skyColor[0] = 0.125;
    const kept = ["mode", "exposure", "skyColor"].sort();
    for (let i = 0; i < 2; i++) {
      const r = await io.show(request(text));
      expect(r).toMatchObject({ shown: true, overruled: [] });
      expect([...(r as { kept: string[] }).kept].sort()).toEqual(kept);
      expect([settings().mode, settings().exposure, settings().skyColor[0]]).toEqual([1, 2, 0.125]);
    }
    expect(await io.show(request((d) => (d.renderSettings.exposure = 1), { named: ["exposure"] }))).toMatchObject({ overruled: ["exposure"] });
    expect(settings().exposure).toBe(1);
  });

  it("goes back to the default when a line is deleted from the text", async () => {
    await io.show(request((d) => (d.renderSettings.exposure = 1), { named: ["exposure"] }));
    expect(await io.show(request())).toEqual({ shown: true, kept: [], overruled: [] });
    expect(settings().exposure).toBe(0);
  });

  it("says why it can't, and reports nothing in the app", async () => {
    expect(await io.show(request(undefined, { data: new Uint8Array(20) }))).toMatchObject({ shown: false, unsaved: false });
    host.during = () => new Promise(() => {});
    void io.open();
    expect(await io.show(request())).toMatchObject({ shown: false, reason: "The app is busy with a dialog or another file" });
    expect(host.log.filter((l) => l.startsWith("error"))).toEqual([]);
  });
});

describe("one at a time", () => {
  it("ignores an operation that starts during another", async () => {
    host.disk.set("/o.implicit", writeFile({ document: Document.create() }));
    host.openPath = "/o.implicit";
    const inner: boolean[] = [];
    host.during = async () => {
      expect(host.blocked).toBe(1);
      inner.push(await io.open(), await io.save(), await io.newFile());
    };
    expect(await io.open()).toBe(true);
    expect(inner).toEqual([false, false, false]);
    expect(host.blocked).toBe(0);
    expect(host.log.filter((l) => l === "chooseOpen")).toHaveLength(1);
  });

  it("lets a dialog that never answers be cancelled", async () => {
    host.during = () => new Promise(() => {});
    const p = io.open();
    await Promise.resolve();
    expect(io.busy).toBe(true);
    host.onCancel();
    expect(await p).toBe(false);
    expect([io.busy, host.blocked]).toEqual([false, 0]);
    expect(host.log.some((l) => l.startsWith("error"))).toBe(false);
    host.during = () => {};
    host.savePath = "/x.implicit";
    expect(await io.save()).toBe(true);
  });

  it("ignores an answer that comes after the cancel", async () => {
    host.disk.set("/o.implicit", writeFile({ document: Document.create() }));
    host.openPath = "/o.implicit";
    let answer = () => {};
    host.during = () => new Promise<void>((r) => (answer = r));
    const p = io.open();
    await new Promise((r) => setTimeout(r));
    host.onCancel();
    await p;
    answer();
    await new Promise((r) => setTimeout(r));
    expect(app.installs).toEqual([]);
  });
});

describe("closing", () => {
  it("doesn't ask about a clean document", async () => {
    expect(await io.mayClose()).toBe(true);
    expect(host.log).toEqual([]);
  });

  it("asks about a dirty one", async () => {
    edit();
    expect(await io.mayClose()).toBe(false);
    host.answer = "discard";
    expect(await io.mayClose()).toBe(true);
    host.answer = "save";
    expect(await io.mayClose()).toBe(false);
    host.savePath = "/x.implicit";
    expect(await io.mayClose()).toBe(true);
    expect(host.disk.has("/x.implicit")).toBe(true);
  });

  it("offers to close anyway when it can't check or save", async () => {
    app.quiet = () => Promise.reject(new Error("stuck"));
    expect(await io.mayClose()).toBe(false);
    host.closeAnyway = true;
    expect(await io.mayClose()).toBe(true);
    expect(host.log.at(-1)).toBe("askCloseAnyway stuck");
  });

  it("offers to close anyway while another operation is stuck", async () => {
    host.during = () => new Promise(() => {});
    void io.open();
    host.closeAnyway = true;
    expect(await io.mayClose()).toBe(true);
    expect(host.log.some((l) => l.includes("still being opened"))).toBe(true);
  });
});
