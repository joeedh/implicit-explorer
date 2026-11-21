import { nstructjs } from "../../pathux_core.js";
import { Document } from "../document/document.js";
import { checkVersion, FILE_VERSION, versionToInt, type FileVersion } from "../version.js";
import { installUnknownClassHandler } from "./unknown_class.js";

export const FILE_MAGIC = "IMPX";
export const FILE_EXT = "implicit";

/** Block types. SCRN holds the screen (layout and editor view state), DOCM the Document. */
export const BLOCK_SCREEN = "SCRN";
export const BLOCK_DOCUMENT = "DOCM";

export interface FileContents<Screen = unknown> {
  version: FileVersion;
  document?: Document;
  screen?: Screen;
}

interface Block {
  type: string;
  data: unknown;
}

interface FileHelperLike {
  write(blocks: Block[]): DataView;
}

type FileHelperCtor = new (params: {
  magic: string;
  ext: string;
  blocktypes: string[];
  version: FileVersion;
}) => FileHelperLike;

function makeHelper(): FileHelperLike {
  const FileHelper = (nstructjs as unknown as { filehelper: { FileHelper: FileHelperCtor } }).filehelper.FileHelper;
  return new FileHelper({
    magic: FILE_MAGIC,
    ext: "." + FILE_EXT,
    blocktypes: [BLOCK_SCREEN, BLOCK_DOCUMENT],
    version: { ...checkVersion(FILE_VERSION) },
  });
}

/**
 * Serialize a file. The layout (from nstructjs FileHelper) is magic, version, the struct
 * scripts of every registered class, then blocks; reading parses those embedded scripts,
 * so files load against the schema they were written with.
 */
export function writeFile(contents: { document: Document; screen?: unknown }): Uint8Array {
  const blocks: Block[] = [];
  if (contents.screen !== undefined) {
    blocks.push({ type: BLOCK_SCREEN, data: contents.screen });
  }
  blocks.push({ type: BLOCK_DOCUMENT, data: contents.document });

  const view = makeHelper().write(blocks);
  return new Uint8Array(view.buffer, view.byteOffset, view.byteLength).slice();
}

/** Copy into a fresh, exactly-sized ArrayBuffer. FileHelper reads to the end of the
 *  underlying buffer, which for a small pooled Node Buffer runs past the file's bytes. */
function freshView(data: ArrayBuffer | ArrayBufferView): DataView {
  const src =
    data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new DataView(src.slice().buffer);
}

interface ReadStruct {
  parse_structs(scripts: string, defined: unknown, version: number): void;
  read_object(data: unknown, structId: number, uctx: unknown): unknown;
  onUnknownClass?: unknown;
  onSerializeUnknown?: unknown;
}

interface Binpack {
  unpack_context: new (version?: number) => { i: number };
  unpack_static_string(view: DataView, uctx: unknown, len: number): string;
  unpack_short(view: DataView, uctx: unknown): number;
  unpack_byte(view: DataView, uctx: unknown): number;
  unpack_int(view: DataView, uctx: unknown): number;
  unpack_string(view: DataView, uctx: unknown): string;
  unpack_bytes(view: DataView, uctx: unknown, len: number): unknown;
}

/**
 * Reads the FileHelper format. FileHelper.read itself can't be used: it parses the
 * embedded scripts into a private STRUCT that never sees the global manager's
 * onUnknownClass hook, so a removed class silently becomes an nstructjs dummy. This is
 * the same loop with the hooks copied onto the reading STRUCT.
 */
export function readFile<Screen = unknown>(data: ArrayBuffer | ArrayBufferView): FileContents<Screen> {
  installUnknownClassHandler();

  const ns = nstructjs as unknown as {
    STRUCT: new () => ReadStruct;
    manager: ReadStruct;
    binpack: Binpack;
  };
  const bp = ns.binpack;
  const view = freshView(data);
  const uctx = new bp.unpack_context();

  if (bp.unpack_static_string(view, uctx, 4) !== FILE_MAGIC) {
    throw new Error("not an Implicit Explorer file (bad magic)");
  }
  const version: FileVersion = {
    major: bp.unpack_short(view, uctx),
    minor: bp.unpack_byte(view, uctx),
    micro: bp.unpack_byte(view, uctx),
  };
  const fileVersion = versionToInt(version);

  const struct = new ns.STRUCT();
  struct.onUnknownClass = ns.manager.onUnknownClass;
  struct.onSerializeUnknown = ns.manager.onSerializeUnknown;
  struct.parse_structs(bp.unpack_string(view, uctx), ns.manager, fileVersion);

  const contents: FileContents<Screen> = { version };
  while (uctx.i < view.byteLength) {
    const type = bp.unpack_static_string(view, uctx, 4);
    const len = bp.unpack_int(view, uctx);
    const structId = bp.unpack_int(view, uctx);
    const raw = bp.unpack_bytes(view, uctx, len);
    if (structId < 0) {
      console.warn(`ignoring non-struct file block "${type}"`);
      continue;
    }
    const obj = struct.read_object(raw, structId, new bp.unpack_context(fileVersion));

    if (type === BLOCK_DOCUMENT) {
      if (!(obj instanceof Document)) {
        throw new Error("file's DOCM block is not a Document");
      }
      contents.document = obj;
    } else if (type === BLOCK_SCREEN) {
      contents.screen = obj as Screen;
    } else {
      console.warn(`ignoring unknown file block "${type}"`);
    }
  }
  return contents;
}

/** The embedded schema a file written now would carry; used by the schema golden test. */
export function currentSchema(): string {
  return (nstructjs as unknown as { write_scripts(): string }).write_scripts();
}
