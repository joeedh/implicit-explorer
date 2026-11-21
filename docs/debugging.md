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
