# Debugging guide

Running notes on how to diagnose problems in this project. Add an entry whenever a bug
took real effort to find, or when you learn a diagnostic technique worth reusing.

## Entry format

- **Symptom:** what you saw
- **Cause:** what was actually wrong
- **Fix:** what changed (commit hash if useful)
- **How to spot it next time:** the check, log, or tool that reveals it

## Entries

### Window, UI and titlebar all tiny under NW.js

- **Symptom:** the NW.js window opens small, and every control (and the OS titlebar) is
  tiny on a high-DPI screen.
- **Cause:** the launcher passed `--force-device-scale-factor=1`, copied from a test
  launcher where it keeps screenshots pixel-stable. It makes Chromium ignore Windows display
  scaling.
- **Fix:** the flag is now opt-in (`node nwjs/launch.mjs --scale1`).
- **How to spot it next time:** `node tools/cdp.mjs eval devicePixelRatio` returns 1 on a
  screen that Windows scales above 100%.

### A removed node class loads as an nstructjs dummy instead of a placeholder

- **Symptom:** a file containing a node class that no longer exists loads without error,
  but the node comes back as a bare object of class `cls` with no `_origClsname`. Our
  `onUnknownClass` hook never runs.
- **Cause:** `nstructjs.filehelper.FileHelper.read` parses the file's embedded scripts into
  a private `new STRUCT()`. The hook is installed on `nstructjs.manager`, which that
  private STRUCT never sees.
- **Fix:** `src/core/file/file_format.ts` reads the FileHelper layout itself and copies the
  hooks onto the reading STRUCT. `FileHelper.write` is still used for writing.
- **How to spot it next time:** `tests/unknown_class.test.ts` unregisters a node class and
  reloads a file.

### Vector fields show 0 (and "m" units) until edited

- **Symptom:** a `vec3` datapath shown with `c.prop()` displays `0 m` in every slider,
  although the model holds other values.
- **Cause:** path.ux bug. `VectorPanel.updateFromPath` returned right after its first-time
  name rebuild, so the value and the decimalPlaces/unit settings in that delivery were
  lost. Push-based path watchers don't redeliver an unchanged value.
- **Fix:** joeedh/path.ux#16, which also adds `tests/vectorpanel_first_delivery.test.ts`
  in path.ux.
- **How to spot it next time:** find the widget over CDP and compare `panel.value` with
  `api.getValue(ctx, path)`.

### Tab bar icons (+, ×) missing until hovered

- **Symptom:** the area tab bars draw no "+" or "×" until the mouse moves over them.
- **Cause:** the tab bar copies icons from the icon sheet `<img>` into its canvas once. A
  freshly built SVG data URL wasn't decoded yet at first draw, and the tab bar only
  repaints on hover.
- **Fix:** `main.ts` awaits `iconsheet.decode()` before `AppState.start`.
- **How to spot it next time:** icons drawn as DOM `<img>` or CSS backgrounds are fine
  while canvas-drawn ones are missing.

### Saving or undoing throws "Unknown struct" after loading a file with a removed class

- **Symptom:** a file that uses a node (or socket) class this build no longer has loads,
  but the next save, snapshot undo or group copy throws `Unknown struct graph.X`.
- **Cause:** the placeholder class was only known to the file's private STRUCT inside
  `readFile`. Writing resolves struct names in the global `nstructjs.manager`, which
  never saw it.
- **Fix:** `src/core/file/unknown_class.ts` synthesizes a placeholder class per missing
  name (`MissingNode`, `MissingSocket` or a plain struct subclass) and registers it
  globally under the original name, with the file's extra fields appended.
- **How to spot it next time:** `tests/unknown_class.test.ts` round-trips a removed node
  and a removed socket through snapshot, save and reload.

### App fails to start: "areaclasses[k].defineAPI is not a function"

- **Symptom:** nothing appears; the console shows the error from `makeAPI` in
  `new AppState`.
- **Cause:** `simple.AppState` calls a static `defineAPI` on every registered area class.
  `simple.Editor` has one, but path.ux's `NodeEditor` is a plain `Area`.
- **Fix:** `GraphEditor` declares a static `defineAPI` that returns its struct unchanged.
- **How to spot it next time:** any new editor that extends `Area` (not `simple.Editor`)
  needs the same static.

### Frame-all leaves nodes cut off

- **Symptom:** framing the graph leaves the bottom of tall nodes outside the view.
- **Cause:** `node.size` is the definition's default size; frames grow to fit their rows.
  Right after a graph is shown, the frames haven't been laid out yet either.
- **Fix:** `GraphEditor.frameAll` measures `view.frames` and runs again two animation
  frames after the first bind.
- **How to spot it next time:** compare `view.frames.get(id).getBoundingClientRect()` with
  `node.size * zoom`.

## Inspecting generated shaders

- `window._debug.compileDocument(_appstate.document)` returns the compiled scene: `wgsl`,
  `messages`, `slots` and `lineNodes`.
- `node tools/validate_wgsl.mjs [file.wgsl …]` compiles WGSL in the running app, including
  a pipeline build. With no arguments it checks the codegen goldens in
  `tests/golden/wgsl/`.
