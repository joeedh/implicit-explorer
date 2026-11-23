import { FILE_EXT } from "./file_format.js";

/** The parts of Node that are needed. NW.js has them in the page. */
interface NodeFs {
  readFileSync(path: string): Uint8Array;
  writeFileSync(path: string, data: Uint8Array): void;
  renameSync(from: string, to: string): void;
  rmSync(path: string, opts: { force: boolean }): void;
  existsSync(path: string): boolean;
  realpathSync(path: string): string;
}

function fs(): NodeFs {
  return (globalThis as unknown as { require(name: string): NodeFs }).require("fs");
}

/** Errors that a rename over an open file gives on Windows, where writing to it may still work. */
const RENAME_REFUSED = new Set(["EPERM", "EACCES", "EBUSY"]);

/**
 * Writes a file so that a crash halfway leaves the old one: to a temporary file beside it,
 * which then takes its place. If that's refused, it writes directly.
 */
export function writeFileSafely(path: string, data: Uint8Array, disk: NodeFs = fs()) {
  // a link stays one, and what it points to is written
  const target = disk.existsSync(path) ? disk.realpathSync(path) : path;
  const temp = `${target}.${Date.now().toString(36)}.tmp`;
  try {
    disk.writeFileSync(temp, data);
    disk.renameSync(temp, target);
  } catch (e) {
    if (!RENAME_REFUSED.has((e as { code?: string }).code ?? "")) {
      throw e;
    }
    disk.writeFileSync(target, data);
  } finally {
    disk.rmSync(temp, { force: true });
  }
}

/** Shows a native file dialog; resolves to undefined when it's cancelled. */
function pick(saveAs: string | undefined): Promise<string | undefined> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = `.${FILE_EXT}`;
    input.style.display = "none";
    if (saveAs !== undefined) {
      input.setAttribute("nwsaveas", saveAs);
    }
    const end = (path: string | undefined) => {
      input.remove();
      resolve(path !== undefined && path !== "" ? path : undefined);
    };
    input.addEventListener("change", () => end((input.files?.[0] as (File & { path?: string }) | undefined)?.path ?? input.value));
    input.addEventListener("cancel", () => end(undefined));
    document.body.appendChild(input);
    input.click();
  });
}

/** The disk and the native dialogs, for FileHost. */
export const nwFiles = {
  chooseOpen: () => pick(undefined),
  chooseSave: (name: string) => pick(name),
  read: (path: string): Promise<Uint8Array> => Promise.resolve().then(() => fs().readFileSync(path)),
  write: (path: string, data: Uint8Array): Promise<void> => Promise.resolve().then(() => writeFileSafely(path, data)),
  exists: (path: string): boolean => fs().existsSync(path),
  baseName: (path: string): string => path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1),
};
