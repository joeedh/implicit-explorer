# Plan 0006: Polish (phase 7)

Status: pressure-tested and revised (see the last section). In progress: steps 1 to 5 are done.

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
  - Cancelling either dialog rejects with `"cancel"`, which both report as an error.
  - Neither runs while a text field has the focus: path.ux's keymaps skip it.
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
- **They are plain functions, not ToolOps.** A ToolOp holds the tool stack's lock while it waits
  for a dialog, and edits made meanwhile run against the new document afterward.
- **Input is blocked while one runs.** A modal `<dialog>` makes the page inert, and a capture-phase
  key listener swallows everything outside it. It has a Cancel button, the way out if a native
  dialog never answers. A second operation is ignored.
- **Quiet first.** It waits until no undo, tool or group save is pending, for at most 5 s, and
  fails otherwise: a load during an undo left the stack's position at -2. Then it resets the stack
  and swaps the document with no wait in between. A new document's groups are resolved before that.
- A failed open leaves the document, screen and undo stack as they were.
- **Aborts.** If Save inside the prompt is cancelled or fails, so does what asked.
- **New keeps the layout.** New, Open and samples clear the graph editors' selections and frame
  their graphs; New and samples reset the cameras too. Cameras and layout are saved in files, but
  changing them isn't an unsaved change.
- **A file from a newer version** opens as an untitled document with a notice, since saving over it
  would drop what this version doesn't know. Samples open untitled too.
- Open popups and tooltips are ended before a screen is replaced. A leftover one swallowed clicks.

### Disk

- `src/core/file/nw_files.ts` implements the interface with Node's `fs` and NW.js file inputs,
  whose `cancel` event resolves to `undefined`.
- Save resolves links, writes a temporary file beside the target and renames it over. On Windows
  the rename fails when another program has the file open, where a plain write may not, so on
  EPERM, EACCES or EBUSY it writes directly. The temporary file is always removed.
- A name without the extension gets it, and then asks before overwriting a file by that name.
- The page ignores F5, Ctrl+R and dropped files, which would lose the document.

### Hotkeys

- Ctrl+N, Ctrl+O, Ctrl+S and Ctrl+Shift+S are a capture-phase listener on the window, so they work
  in text fields. `registerSaveOpenOps` becomes false.

### Unsaved changes

- The document is dirty when its serialized bytes differ from those saved, opened or created, with
  the active material (a view setting) left out. This is compared only when asked.
- The baseline is taken after groups are resolved, and after a save it is the bytes written.
- **Some undone edits still count:** adding or deleting a node and undoing it changes ids or order.
  The cost is a question that wasn't needed.
- New, Open and closing the window ask first when it's dirty: Save, Don't Save, Cancel. The prompt
  is that same `<dialog>`; closing it in any way is Cancel.
- `nw.Window.get().on("close")` runs it, then `close(true)`. If the check throws or another
  operation is stuck, the prompt says so and offers Close Anyway.
- The window title is `name.implicit - Implicit Explorer`.

### Menu bar

- `simple.Editor.registerAppMenu` with a File and an Edit menu, and `ensureMenuBar()` at the end
  of `makeScreen` and `installScreen`. Files saved before this have no menu bar area, so a loaded
  screen gains one, and one with two loses the second.
- File: New, Open…, Samples (submenu), Save, Save As…. Edit: Undo, Redo. Entries are objects with
  callbacks, a tooltip and a hotkey, because toolpath entries show neither here.
- A user can still split or collapse the bar away; the next New or Open restores it.

## Samples

- `samples/*.implicit`, written by `tools/make_samples.mjs` from headless builders in
  `src/samples/`. A unit test loads each and checks that it compiles without messages.
- `tests/fixtures/` holds copies that are never regenerated, as old files.
- `.gitattributes` marks `*.implicit` as binary.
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
| `room` | Path Trace mode, a large emissive ceiling, bounced light |
| `groups` | one group instanced three times with different settings |

- `tools/smoke_samples.mjs` opens each in the running app, waits for it to converge in both
  modes, and fails on a message, a console error, or an image that's all sky.

## Upstream hooks (path.ux)

1. **Replace… items.** `NodeGraphView` gets an overridable item source for the Replace… menu,
   instead of always offering every registered node type.
2. **Socket types.** `buildGroupDesigner` and `buildAddSocketRow` take an optional list of socket
   types to offer. `NodeGraphView` builds such rows itself for proxy nodes, so it needs the list as
   well.

- The design is in path.ux, `documentation/plans/node-menu-hooks.md`, with its pressure test.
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
- **Heavy scenes stuck on small tiles** (see The moving preview): find why, and whether a retry at
  a larger tile pays.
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

1. Moving preview fixes (done)
2. Files and the menu bar (done)
3. Samples and their smoke test (done)
4. Docs (done)
5. Performance pass
6. Upstream hooks (branch only, until approved)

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

## Pressure test (2026-11-23)

A fresh agent attacked the draft, in the code and in the running app.

### Survived

- The menu bar works under NW.js across saves, loads, splits and old files. Its hotkeys don't
  collide with the node editors'.
- Truncated, empty and corrupt files fail to open without changing anything.
- File inputs open without a user gesture, and have a `cancel` event.
- Samples with groups build and write headless, byte for byte the same each time.
- All 33 listed nodes have descriptions. The upstream hook points are as described.

### Broke, and how the plan changed

| Problem | Change |
|---|---|
| File operations as ToolOps: edits made during a dialog ran against the new document, and a second operation queued up instead of being ignored. | Plain functions, with input blocked. |
| Loading during an undo broke the undo stack. | Wait until it's quiet, then swap without waiting. |
| A path.ux popup isn't modal: Delete removed a node under it, and it never took the focus. | A `<dialog>`. |
| Tooltips outlived a replaced screen and swallowed clicks. | Ended first. |
| Bytes changed without an edit: the active material, undone node edits, definitions synced on leaving. | The active material is left out and definitions are flushed first. Undone node edits count. |
| File hotkeys did nothing in text fields. | A capture-phase listener. |
| Renaming over a file that's open elsewhere fails on Windows, and replaces links. | Resolve links, fall back to a plain write. |
| Menu entries by toolpath show no tooltip or hotkey. | Object entries. |
| Samples kept the old selection, pan and zoom, so Delete hit a node of the new document. | Cleared and framed. |
| Files from a newer version opened silently. | They open untitled, with a notice. |
| A loaded screen lost its header backgrounds. | `completeSetCSS`. |
| The sample files can't be both regenerated and old-file fixtures. | Separate fixtures. |

### Not changed

- The agent called the performance pass and the upstream hooks over-scoped. They are in plan 0001's
  phase 7, so they stay, but last.

### Not verified

- `cancel` with `nwsaveas`, which needs the native dialog and can't be driven over CDP. The user
  tried the dialogs by hand after step 2, and they work.
- NW.js's `close` event was tested in step 2 and works.

## Results

### Step 2: files and the menu bar

- **Tests:** `tests/file_io.test.ts` and `tests/nw_files.test.ts`, and app scripts with real keys
  and clicks, where the native dialogs were replaced.
- **Found on the way:** undo keys did nothing after a file was opened, since a loaded screen isn't
  an `AppScreen`. White scrollbars and a tooltip by itself had similar causes. See
  `docs/debugging.md`.
- **Differs from the plan:** with several menu bars, all are dropped and one is made, because
  removing the extra ones left a gap. The menu bar shows no notes, which pushed the menus aside.
- **Not done:** flushing an open group definition before a save. An edit inside one can make the
  document look unsaved again when the definition is left.

### Step 3: samples

- **Found on the way:** vector and color inputs were lost on load, undo and Duplicate Material. It
  was found by comparing each file with what its builder makes. See `docs/debugging.md`. The app had
  a workaround until path.ux PR #22 fixed it.
- **Frame all** stopped at a scale of 0.2 and was off center past it. It now goes down to 0.1 and
  stays centered. At 0.1, two nodes of `materials` and two of `room` are still outside.
- **Tests:** `tests/samples.test.ts` checks that each file compiles without messages and matches its
  builder, and that the old files in `tests/fixtures/` load with their values.
- `tools/smoke_samples.mjs` passes for all seven, in both modes. Coverage is measured in the Normals
  debug view, where the sky is one color. The images were also looked at.
- In `room`, the preview is nearly black, because only the path tracer sees the ceiling's light.
  The sample opens in Path Trace mode.
- Opening one doesn't mark the document as changed.

### Step 4: docs

- `docs/user-guide.md`, `docs/architecture.md` and `readme.md`.
- **Differs from the plan:** the node reference is its own file, `docs/node-reference.md`, with every
  input, setting and default. `src/graph/node_reference.ts` writes it, and
  `tests/node_reference.test.ts` fails when it's out of date or a tooltip is missing.
- `tests/docs.test.ts` checks the links, the sample and function lists, the example script, and the
  files that `CLAUDE.md` and the architecture page name.
- The path.ux fix for vector inputs is PR #22, merged on 2026-11-23.

### Step 5: performance, graph UI

Done in path.ux (`documentation/plans/node-editor-large-graphs.md`, PR #23, merged on 2026-11-24)
and path-controller (PR #2). The app opts in with `view.lazyEditors = true` in `GraphEditor.init`.

- 226 nodes: shown in 0.24 to 0.38 s instead of 4.5 to 5.6 s, so the target of 2 s is met. The value
  editors in the view follow within 1.5 s.
- Panning takes 17 to 20 ms per frame instead of 60 to 141.
- A sync after an edit takes about 10 ms instead of 240. An idle editor no longer syncs. It did so
  about once every 2 s, and that was a bug in the path watcher.
- Still slow: 1,000 nodes panned fully zoomed out, at 160 to 220 ms per frame.

### Step 5: performance, renderer

- **Heavy scenes on small tiles:** plan 0007. The 225-box scene renders 4 times as fast with 8
  bounces, and as fast as a lucky load did before with 4. 400 boxes are 3 times as fast, 60 boxes 2 to
  4 times.
- **Stalls while orbiting** were the graph's idle re-sync, which path.ux PR #23 fixes. In 12 s of
  orbiting with 75 boxes, the old build had 11 and 32 frames over 40 ms (up to 384 ms) in two runs,
  the new one none (33 ms at most).
- **Measured again:** 256 samples of `open` take about 16 s (20 in phase 6), 64 of `room` about 6 s (36
  to 53). Other programs used the machine in phase 6, so not all of that is the change: with the old
  scheduler, `room` took 8 to 16 s now.

### Step 6: upstream hooks

Done on the local path.ux branch `implicit-explorer/node-menu-hooks` and the app branch
`phase7-menu-hooks`. Not merged.

- Replace… and the Add menus offer what the graph's family allows. Inside a group they leave out the
  output nodes, which were offered and then refused.
- A group's socket menus offer the family's four types instead of eight.
- **Found on the way:** an editor split inside a group had a Group panel that refused every edit.
  The panel was built before the view had a context. Fixed in path.ux and here.
- **Also fixed:**
  - A group's Input and Output nodes could be deleted, replaced and duplicated, which broke the group.
    path.ux now refuses that.
  - Ctrl+G accepted output nodes. Grouping them, and duplicating one that an old file has inside a
    group, is now refused.
  - An editor's header now shows why the last edit was refused, until the next press. Refusals were
    silent, and Ctrl+G on a whole graph is now a common one.
- **Open:** an old file's group that holds an output node can still be instanced and ungrouped. The
  compiler warns and ignores that output.
