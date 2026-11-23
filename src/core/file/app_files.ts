import type { AppState } from "../app.js";
import { SAMPLES } from "../../samples/list.js";
import { FileIO, type FileHost, type UnsavedAnswer } from "./file_io.js";
import { ask, block, modalOpen } from "./modal.js";
import { nwFiles } from "./nw_files.js";

const APP_NAME = "Implicit Explorer";

interface NwWindow {
  title: string;
  close(force?: boolean): void;
  on(event: "close", cb: () => void): void;
  removeAllListeners(event: "close"): void;
}

declare const nw: { Window: { get(): NwWindow } } | undefined;

/** The menu and key commands that work on files. */
export interface FileCommand {
  name: string;
  hotkey?: string;
  description: string;
  run(files: FileIO): unknown;
}

export const FILE_COMMANDS: Record<"new" | "open" | "save" | "saveAs", FileCommand> = {
  new: { name: "New", hotkey: "Ctrl-N", description: "Start a new document", run: (f) => f.newFile() },
  open: { name: "Open…", hotkey: "Ctrl-O", description: "Open a file", run: (f) => f.open() },
  save: { name: "Save", hotkey: "Ctrl-S", description: "Save to the open file, or ask for one", run: (f) => f.save() },
  saveAs: { name: "Save As…", hotkey: "Ctrl-Shift-S", description: "Save to another file", run: (f) => f.saveAs() },
};

function makeHost(state: AppState): FileHost {
  return {
    ...nwFiles,
    askUnsaved: (name) =>
      ask<UnsavedAnswer>(
        `Save the changes to ${name}?`,
        [
          { label: "Save", value: "save", description: "Save the changes, then go on" },
          { label: "Don't Save", value: "discard", description: "Lose the changes" },
          { label: "Cancel", value: "cancel", description: "Go back to the document" },
        ],
        "cancel"
      ),
    askOverwrite: (name) =>
      ask(
        `There is already a file named ${name}. Replace it?`,
        [
          { label: "Replace", value: true, description: "Save over the file that's there" },
          { label: "Cancel", value: false, description: "Keep that file and don't save" },
        ],
        false
      ),
    askCloseAnyway: (reason) =>
      ask(
        `${reason} Close anyway and lose unsaved changes?`,
        [
          { label: "Keep Open", value: false, description: "Go back to the document" },
          { label: "Close Anyway", value: true, description: "Close, and lose unsaved changes" },
        ],
        false
      ),
    block,
    notify: (message) => state.ctx.message(message),
    reportError: (message) => state.ctx.error(message, 8000),
    showName: (name) => {
      document.title = `${name} - ${APP_NAME}`;
      if (typeof nw !== "undefined") {
        nw.Window.get().title = document.title;
      }
    },
  };
}

/** Opens one of the sample files that come with the app. */
export function openSample(files: FileIO, name: string): Promise<boolean> {
  const sample = SAMPLES.find((s) => s.name === name);
  if (sample === undefined) {
    throw new Error(`There is no sample named ${name}`);
  }
  return files.openCopy(sample.title, async () => {
    const res = await fetch(`../samples/${sample.name}.implicit`);
    if (!res.ok) {
      throw new Error(`the sample's file is missing (${res.status})`);
    }
    return new Uint8Array(await res.arrayBuffer());
  });
}

function keyCommand(e: KeyboardEvent): FileCommand | undefined {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) {
    return undefined;
  }
  switch (e.code) {
    case "KeyN":
      return e.shiftKey ? undefined : FILE_COMMANDS.new;
    case "KeyO":
      return e.shiftKey ? undefined : FILE_COMMANDS.open;
    case "KeyS":
      return e.shiftKey ? FILE_COMMANDS.saveAs : FILE_COMMANDS.save;
  }
  return undefined;
}

/**
 * Makes the file operations, their keys and the question on closing the window. The keys are
 * taken before path.ux sees them, because its keymaps don't run in text fields.
 */
export function installFiles(state: AppState): FileIO {
  const host = makeHost(state);
  const files = new FileIO(state, host);
  host.showName(files.name);

  const onKey = (e: KeyboardEvent) => {
    if (modalOpen()) {
      // the dialog's own keys (Tab, Enter, Escape) are the browser's default actions
      e.stopImmediatePropagation();
      return;
    }
    const reload = e.code === "F5" || (e.ctrlKey && e.code === "KeyR");
    const cmd = e.type === "keydown" ? keyCommand(e) : undefined;
    if (reload || cmd !== undefined) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
    if (cmd !== undefined && !e.repeat) {
      void cmd.run(files);
    }
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKey, true);

  // a dropped file would replace the page
  for (const type of ["dragover", "drop"]) {
    window.addEventListener(type, (e) => e.preventDefault());
  }

  if (typeof nw !== "undefined") {
    const win = nw.Window.get();
    let asking = false;
    // a reloaded page leaves its listeners behind
    win.removeAllListeners("close");
    win.on("close", () => {
      if (asking) {
        return;
      }
      asking = true;
      files
        .mayClose()
        .catch((e) => {
          console.error(e);
          return host.askCloseAnyway("Something went wrong while closing.");
        })
        // the window must be closable whatever happens
        .catch(() => true)
        .then((ok) => {
          asking = false;
          if (ok) {
            win.close(true);
          }
        });
    });
  }
  return files;
}
