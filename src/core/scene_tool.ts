import { UI_FACE } from "../theme/theme.js";
import { nodeKey } from "../graph/node_key.js";
import { compileDocument, type NodeMessage } from "../graph/codegen/index.js";
import { OrbitCamera } from "../render/camera.js";
import { OffscreenRenderer, SceneError } from "../render/offscreen.js";
import { probe, type PointInfo } from "../render/probe.js";
import { getRenderer } from "../render/renderer.js";
import type { AppState } from "./app.js";
import type { Document } from "./document/document.js";
import type { DebugView } from "./document/render_enums.js";
import { readFile } from "./file/file_format.js";
import type { ShowRequest, ShowResult } from "./file/file_io.js";

/*
 * What tools/scene.mjs calls in the running app, over CDP. Everything goes in and out as JSON, and
 * documents and images as base64. See docs/plans/0012-scene-language.md (Putting a scene in the app).
 */

/** One picture on a sheet. */
export interface SheetCell {
  label: string;
  target: number[];
  distance: number;
  /** Degrees, as in OrbitCamera. */
  yaw: number;
  pitch: number;
  debugView: DebugView;
}

/** A document, and the pictures to make of it. */
export interface SheetScene {
  data: string;
  /** The hash of the code the tool got for it, to notice an app that's older than the tool. */
  hash: string;
  cells: SheetCell[];
}

export interface SheetRequest {
  scenes: SheetScene[];
  /** Of each picture, in pixels. */
  width: number;
  height: number;
  columns: number;
  /** Gives up after this long. */
  timeoutMs: number;
}

/** A message about a node, named by nodeKey. */
export interface ToolMessage {
  key: string | undefined;
  message: string;
  warning: boolean;
}

/** Why something failed: with messages when it's the scene's fault, and which of the scenes it was. */
export interface ToolFailure {
  error: string;
  messages: ToolMessage[];
  scene: number;
}

const LABEL_HEIGHT = 22;

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function messagesOf(doc: Document, messages: readonly NodeMessage[]): ToolMessage[] {
  return messages.map(({ node, message, warning }) => ({ key: node !== undefined ? nodeKey(doc, node) : undefined, message, warning }));
}

export class SceneTool {
  private readonly offscreen = new OffscreenRenderer();
  /** Counts requests for pictures, so that a new one stops the one before. */
  private serial = 0;
  private drawing: Promise<unknown> = Promise.resolve();

  constructor(private readonly state: AppState) {}

  private async open(data: string): Promise<Document> {
    const doc = readFile(fromBase64(data)).document;
    if (doc === undefined) {
      throw new Error("There's no document in it");
    }
    await doc.resolveGroups();
    return doc;
  }

  /** Puts a scene in the app, for the user to see. The hash is that of the code the app makes of it. */
  async show(request: Omit<ShowRequest, "data"> & { data: string }): Promise<ShowResult & { hash?: string }> {
    const result = await this.state.files.show({ ...request, data: fromBase64(request.data) });
    if (!result.shown) {
      return result;
    }
    getRenderer().kick();
    return { ...result, hash: compileDocument(this.state.document).hash };
  }

  /** The open document as a file, to keep before it's replaced. */
  async backup(): Promise<string> {
    await this.state.quiet();
    return toBase64(this.state.serialize());
  }

  /** Whether the app draws code with this hash yet, and what's wrong with it. */
  status(hash: string): { drawing: boolean; messages: ToolMessage[] } {
    const { scene, gpuState } = getRenderer();
    if (gpuState === "failed") {
      return { drawing: false, messages: [{ key: undefined, message: "The app gave up on the GPU. Press Retry in it, or start it again", warning: false }] };
    }
    const seen = scene.scene?.hash === hash;
    return { drawing: seen && scene.live?.hash === hash, messages: seen ? messagesOf(this.state.document, scene.messages()) : [] };
  }

  /** Pictures of scenes on one sheet, as a PNG. The open document isn't touched. */
  async sheet(request: SheetRequest): Promise<{ png: string } | ToolFailure> {
    const serial = ++this.serial;
    const until = performance.now() + request.timeoutMs;
    const check = () => {
      if (serial !== this.serial) {
        throw new Error("Another shot took over");
      }
      if (performance.now() > until) {
        throw new Error(`It wasn't done after ${request.timeoutMs / 1000} seconds`);
      }
    };
    const run = this.drawing.then(() => this.draw(request, check));
    this.drawing = run.catch(() => {});
    return run;
  }

  /** Stops the pictures being made, if any. */
  cancel() {
    this.serial++;
  }

  private async draw({ scenes, width, height, columns }: SheetRequest, check: () => void): Promise<{ png: string } | ToolFailure> {
    const count = scenes.reduce((n, s) => n + s.cells.length, 0);
    const labelled = count > 1;
    const rowHeight = height + (labelled ? LABEL_HEIGHT : 0);
    const sheet = new OffscreenCanvas(width * Math.min(columns, count), rowHeight * Math.ceil(count / columns));
    const ctx = sheet.getContext("2d")!;
    ctx.fillStyle = "#1b1c1f";
    ctx.fillRect(0, 0, sheet.width, sheet.height);
    ctx.fillStyle = "#e8e8ea";
    ctx.font = `14px ${UI_FACE}`;
    ctx.textBaseline = "middle";

    let first = 0;
    for (const [scene, { data, hash, cells }] of scenes.entries()) {
      let doc: Document | undefined;
      try {
        doc = await this.open(data);
        if (compileDocument(doc).hash !== hash) {
          throw new Error("The app is older than the code on disk. Build it and start it again");
        }
        const pictures = cells.map((c) => {
          const camera = new OrbitCamera();
          camera.target.load(c.target as never);
          return { camera: Object.assign(camera, { distance: c.distance, yaw: c.yaw, pitch: c.pitch }), debugView: c.debugView };
        });
        await this.offscreen.render(doc, pictures, width, height, check, (canvas, i) => {
          const x = ((first + i) % columns) * width;
          const y = Math.floor((first + i) / columns) * rowHeight;
          if (labelled) {
            ctx.fillText(cells[i].label, x + 8, y + LABEL_HEIGHT / 2, width - 16);
          }
          ctx.drawImage(canvas, x, y + rowHeight - height);
        });
      } catch (e) {
        return { error: (e as Error).message, messages: e instanceof SceneError ? messagesOf(doc!, e.messages) : [], scene };
      }
      first += cells.length;
    }
    const blob = await sheet.convertToBlob({ type: "image/png" });
    return { png: toBase64(new Uint8Array(await blob.arrayBuffer())) };
  }

  /** The distance and material at some points of a scene. */
  async probe(data: string, points: number[][]): Promise<{ points: PointInfo[] } | ToolFailure> {
    let doc: Document | undefined;
    try {
      doc = await this.open(data);
      return { points: await probe(doc, points) };
    } catch (e) {
      return { error: (e as Error).message, messages: e instanceof SceneError ? messagesOf(doc!, e.messages) : [], scene: 0 };
    }
  }
}
