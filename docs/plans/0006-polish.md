# Plan 0006: Polish (phase 7)

Status: draft, not yet pressure-tested.

## Goal

Plan 0001's phase 7: the path.ux upstream hooks, sample files, docs, and performance tuning.

- **Added to it:** a File menu and a prompt for unsaved work. Nothing in the app saves to the
  open file or opens a sample today, and closing the window loses the document.
- **Out of scope:** anything new in rendering or nodes, recent files, autosave, shared group
  libraries, packaging an installer.

## What is there now

- `Ctrl+S` and `Ctrl+O` run path.ux's `app.save()` and `app.open()`
  (`SimpleScreen.init` adds them to the screen's keymap).
  - Save always asks for a name, even after an earlier save.
  - Cancelling either dialog rejects with `"cancel"`, which Save reports as an error.
  - A failed read shows nothing: `readFile`'s promise has no catch.
- Closing the window discards the document without asking. So do New and Open.
- The undo stack folds repeated datapath edits into its last entry (`foldOrExec`), so comparing
  stack positions can't tell whether the document changed since a save.
- Measured 2026-11-23 on the Xe3 iGPU, 953×1473 canvas:
  - Building the graph UI for 20 boxes (about 61 nodes) takes 1.8 s; for 75 (about 226 nodes),
    6.2 s. That's about 27 ms per node, spread over many path.ux widget functions.
  - Codegen takes 0.6 ms and 2.1 ms for those. Orbiting has a median frame of 17 ms, with rare
    stalls (82 and 247 ms at worst).
  - A 225-box scene costs the preview about 3,100 ms per megapixel, so it's at 1/8 resolution
    while moving, in both modes.

## Files

### Operations

- `src/core/file/file_io.ts` owns New, Open, Open Sample, Save and Save As. It is headless: it
  takes the dialogs, the disk and the prompt as an interface, so unit tests can drive it.
- `src/core/file/nw_files.ts` implements that interface with Node's `fs` and NW.js file inputs.
  - It listens for the input's `cancel` event, so a cancel resolves to `undefined` and isn't an
    error.
  - Save writes to a temporary file beside the target and renames it over, so a crash halfway
    doesn't destroy the old file.
- ToolOps `app.new`, `app.open`, `app.save`, `app.save_as` and `app.open_sample` call it, all
  with `NO_UNDO`. `registerSaveOpenOps` becomes false and the app adds the hotkeys itself:
  Ctrl+N, Ctrl+O, Ctrl+S, Ctrl+Shift+S.
- **One at a time.** An operation that starts while another runs is ignored.
- Every operation awaits `AppState.settle()` first, so a pending group save is in the file.
- A failed open leaves the current document, screen and undo stack as they were.
- A sample opens as an untitled document, so Save asks for a name and can't overwrite the sample.

### Unsaved changes

- The document is dirty when its serialized bytes (`nstructjs` struct write of the Document
  only) differ from those at the last save, open or new. This is compared only when asked, so it
  costs nothing while editing.
- New, Open and closing the window ask first when it's dirty: Save, Don't Save, Cancel.
- The prompt is an in-page path.ux popup, not `window.confirm`, which would block CDP.
- `nw.Window.get().on("close")` runs it, then `close(true)`. If the check itself throws, the
  window asks with a generic message and can still be closed.
- The window title is `name.implicit - Implicit Explorer`.

### Menu bar

- `simple.Editor.registerAppMenu` with a File and an Edit menu, and `ensureMenuBar()` at the end
  of `makeScreen` and `installScreen`. Files saved before this have no menu bar area, so a loaded
  screen gains one.
- File: New, Open…, Samples (submenu), Save, Save As…. Edit: Undo, Redo.
- Every entry has a tooltip and shows its hotkey.

## Samples

- `samples/*.implicit`, written by `tools/make_samples.mjs` from headless builders in
  `src/samples/`. The committed files also serve as old-file fixtures: a unit test loads each and
  checks that it compiles without messages.
- They hold no screen block, so opening one keeps the current layout and camera. Each is composed
  for the default camera, and Open Sample resets the cameras.
- The set:

| File | Shows |
|---|---|
| `blend` | smooth union, intersect and subtract |
| `tower` | twist and bend on a repeated profile |
| `colonnade` | Repeat, Transform, a ground plane |
| `gyroid` | a shell from an Expression node |
| `materials` | Principled, noise, Mix Surface, Set Material |
| `room` | Path Trace mode, an emissive lamp, bounced light |
| `groups` | one group instanced three times with different settings |

- `tools/smoke_samples.mjs` opens each in the running app, waits for it to converge in both
  modes, and fails on a message, a console error, or an image that's all sky.

## Upstream hooks (path.ux)

1. **Replace… items.** `NodeGraphView` gets an overridable item source for the Replace… menu,
   instead of always offering every registered node type.
2. **Socket types.** `buildGroupDesigner` and `buildAddSocketRow` take an optional list of socket
   types to offer.

- Today `FamilyDelegate.check` refuses the wrong choices, but the menus still offer them.
- These go on a branch in the submodule with tests. Opening the PR needs the user's approval.
  The app works without them until the submodule is bumped.

## Docs

- `docs/user-guide.md`: the editors, the node reference (one line per node, generated from the
  node classes' descriptions, with a unit test that fails when it's out of date), the expression
  language, materials, render settings, files and shortcuts.
- `docs/architecture.md`: how the code is organized now. Plans stay the record of why.
- The readme points at both.

## Performance

- **Gate:** profile first. Only change what the profile shows, and record the numbers.
- **Graph UI.** Target: a 226-node graph is usable within 2 s of opening. Candidates, in order:
  - build node frames in batches over several animation frames, nearest the view center first
  - skip the property rows of frames outside the view until they scroll in
  - anything in the per-node cost that the profile singles out

  All are path.ux changes, so they follow the same PR rule as the hooks.
- **Stalls while orbiting.** Find what the 82 to 250 ms frames are (garbage collection, the GPU
  process, or layout) with a trace before changing anything.
- **Renderer.** Re-measure `open`, `room` and the 225-box scene against the phase 6 figures.

## The moving preview

Commit `a2cfe7d` (plan 0005, the low stage) was implemented without a pressure test, against the
project's rule. A fresh agent then tested it, with the real renderer code on a fake GPU.

**Survived:** buffer sizes, bind groups, epochs, per-kernel estimates, idling, device loss, two
views, the denoiser.

**Broke, now fixed:**

| Problem | Change |
|---|---|
| The first moves after each code change showed mostly background for 7 or more frames: the preview had only been measured on a tiny region, and dispatches grow 1.5x at a time. | `Warmup` measures the kernel first, with dispatches that grow in a region that's never shown. A dispatch that takes at most 50 ms in the worst case may grow faster. The low stage's scale is one that a single dispatch covers. |
| The preview's arrival started a finished image over, and blanked the canvas in mid-orbit. | It resets nothing. The low stage switches at the next reset. |
| The first full dispatches after a move used the cost of the view before it (107 ms where 12 were meant). | They start from 32k pixels. |
| A dispatch too short for the timestamps read as free. | It counts as 0.05 ms. |
| The last, small dispatch of an image set what the next could grow from. | Typical sizes count too. |
| An ambient occlusion change during the low stage mixed two settings. | The low stage's uniforms are checked while it shows. |
| Tiles too large for a view that had become slower stayed. | They shrink at 1.5 times the cap. |
| A device lost while starting left the renderer "ready" without one. | Checked after starting. |

- **Tests.** `tests/render_sim.test.ts` runs the renderer on that fake GPU (`tests/sim/`), with
  random events. 15 of 16 deliberate bugs fail it. The other, not keeping the loop awake to finish
  a warm-up, needs an order of events that the fake GPU can't produce.
- **On the real GPU:** every early moved frame covers the canvas in both test scenes, and a warm-up
  resets nothing. Single frames later in an orbit still miss (7% and all of the canvas, one frame
  each in 40), when the GPU is late.
- **Open, older than this:** with two views, orbiting one while the other accumulates leaves
  background, because the scale is picked for the whole frame's budget.
- **Open, older than this:** a heavy scene can settle on 32-pixel tiles and then path trace at half
  speed or less (about 9,000 ms per megapixel instead of 4,500). Which happens depends on one
  early timing. Both builds do it.

## Order

1. Moving preview fixes
2. Files and the menu bar
3. Samples and their smoke test
4. Performance pass
5. Upstream hooks (branch only, until approved)
6. Docs

## Tests

- Unit: file operations with fake dialogs (cancel, failed read, failed write, dirty prompt
  answers, reentry), dirty detection, samples load and compile, node reference up to date.
- App: real menu clicks and hotkeys, the close prompt, loading an old file without a menu bar,
  all samples.

## Risks

1. **Dirty detection can be wrong** if something the user didn't do changes the serialized
   document, such as node sizes written by the graph view.
2. **The menu bar area** is saved in the screen and could be duplicated or lost across saves,
   loads and layout changes.
3. **Batching node frames** changes when frames exist, and code that measures them (`frameAll`,
   links, badges) assumes they're all there.
4. **NW.js close handling** can trap the user in the window if the prompt fails.
