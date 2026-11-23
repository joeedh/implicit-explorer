import { Menu, NoteFrame, createMenu, simple, type Container, type MenuTemplate, type Screen } from "../pathux.js";
import { SAMPLES } from "../samples/list.js";
import type { AppState } from "./app.js";
import { FILE_COMMANDS, openSample, type FileCommand } from "./file/app_files.js";

type MenuContext = Parameters<typeof createMenu>[0];

/** The menu bar's area class name, which path.ux keeps out of the editor lists. */
const MENU_AREA = "menu";

function fileEntry(state: AppState, cmd: FileCommand) {
  return { name: cmd.name, hotkey: cmd.hotkey, tooltip: cmd.description, callback: () => void cmd.run(state.files) };
}

function fileMenu(state: AppState, ctx: MenuContext): MenuTemplate {
  const samples = createMenu(
    ctx,
    "Samples",
    SAMPLES.map((s) => ({ name: s.title, tooltip: s.description, callback: () => void openSample(state.files, s.name) }))
  );
  samples.tooltip = "Open one of the files that come with the app, as a copy";
  return [
    fileEntry(state, FILE_COMMANDS.new),
    fileEntry(state, FILE_COMMANDS.open),
    samples,
    Menu.SEP,
    fileEntry(state, FILE_COMMANDS.save),
    fileEntry(state, FILE_COMMANDS.saveAs),
  ];
}

function editMenu(state: AppState): MenuTemplate {
  return [
    { name: "Undo", hotkey: "Ctrl-Z", tooltip: "Take back the last change", callback: () => void state.undo() },
    { name: "Redo", hotkey: "Ctrl-Shift-Z", tooltip: "Make the change again that was taken back", callback: () => void state.redo() },
  ];
}

/** Sets up the menu bar that AppState.ensureMenuBar puts into a screen. */
export function registerMenus(state: AppState) {
  simple.Editor.registerAppMenu((ctx, container, bar) => {
    const row = container as Container;
    // notes would push the menus aside; the editors' headers show them too
    for (const notes of [...(bar as simple.Editor).header!.traverse(NoteFrame)]) {
      notes.remove();
    }
    const file = row.menu("File", []);
    file.template = () => fileMenu(state, ctx as MenuContext);
    file.description = "Open and save files";
    const edit = row.menu("Edit", []);
    edit.template = () => editMenu(state);
    edit.description = "Undo and redo";
  });
}

/**
 * Takes out the menu bars if there are several: a split can copy one, and files keep the
 * copies. ensureMenuBar then makes one that's as wide as the screen.
 */
export function dropExtraMenuBars(screen: Screen) {
  const bars = screen.sareas.filter((s) => (s.area?.constructor as { define?(): { areaname?: string } } | undefined)?.define?.().areaname === MENU_AREA);
  for (const bar of bars.length > 1 ? bars : []) {
    screen.collapseArea(bar);
  }
}
