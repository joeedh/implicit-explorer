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

### Render loop never goes idle

- **Symptom:** `renderStats().looping` stays true after the image converges, and the GPU
  never idles.
- **Cause:** the renderer submitted a command buffer every frame, even when no view had
  work to do. Hidden views (width or height 0) also counted as unconverged.
- **Fix:** trace only when some view has work. `RenderView.converged` is true for a 0×0
  canvas, and hidden views don't request a display pass.
- **How to spot it next time:** watch `_debug.renderStats().looping` after the samples
  reach the target.

### Stripes near the horizon, or a striped shell around a twisted or bent shape

- **Symptom:** bands of false hits where rays graze a warped shape or point at the sky.
- **Cause:** two problems together.
  - The warp's distance bound shrank steps so much in the far field that rays ran out of
    steps.
  - An exhausted march counted as a hit anywhere within 0.02·t of the surface.
- **Fix:** `sdf_warp_step` and the Reach cylinder bound in `sdf_warp`, and an exhaust
  margin of 0.002·t.
- **How to spot it next time:** switch Debug View to Steps. Exhausted rays show red. Check
  the bound with `node tools/lipschitz_check.mjs`, including a far-field case.

### Tile-sized patches of streaky, wrong colors after a reset

- **Symptom:** after changing the debug view or another setting, a few 64×64 blocks show
  horizontal streaks of the previous image's colors.
- **Cause:** the tile picker moved its base as it picked tiles, so the index wrapped and
  one dispatch could hold the same tile twice with consecutive rounds. Those two
  workgroups raced on the same pixels: round 0's overwrite against round 1's add.
- **Fix:** `pickTiles` in `src/render/schedule_model.ts` keeps the base fixed and is unit
  tested for duplicates.
- **How to spot it next time:** read a pixel's sample count with
  `await view.readPixel(x, y)` (view from `_debug.renderer().views`). Every pixel of a
  converged tile should have exactly `target` samples. 31 or 62 means lost or doubled
  rounds.

### GPU process crash, then `requestAdapter` returns null

- **Symptom:** the canvas goes blank, and the adapter is gone until the app restarts.
- **Cause:** a single submit of about 1.4 s. Windows (TDR) or Chromium's GPU watchdog
  kills the GPU process.
- **Fix:** the cost model caps the worst case of one submit at 500 ms. `getGpu()` no
  longer caches a rejected promise, so Retry works.
- **How to spot it next time:** a `device.lost` with reason "unknown" right after a large
  dispatch. Keep probe experiments to short submits.

### Undo stops working after undoing a snapshot op

- **Symptom:** after undoing a tool built on `DocumentToolOp` (add or remove a material, an
  expression's sockets), the undos before it run without errors but change nothing.
- **Cause:** path.ux runs undo with a `LockedContext`, which keeps context values by
  reference. Snapshot undo replaces the Document, so older ops edited the discarded one.
- **Fix:** `AppContext` defines `document_save`/`document_load`, which path.ux calls instead
  of keeping the reference. Any other context property that reaches into the Document needs
  the same pair.
- **How to spot it next time:** `tests/undo.test.ts` runs graph edits, datapath edits and a
  snapshot op in one stack and checks every step back and forward.

### Solid black discs where shapes touch

- **Symptom:** in the preview, a hard-edged black patch around the contact between a sphere
  and a plane.
- **Cause:** each ambient occlusion tap adds `height - d`. A tap that lands inside another
  shape has a negative `d`, so it added up to twice its share and the sum clamped to black.
- **Fix:** clamp `d` to 0 in the tap. Open surfaces and their edges don't change.
- **How to spot it next time:** count exactly black pixels in a screenshot, or compare the
  estimate with the exact visibility of a sphere on a plane, `1 - (1 + r^2)^-1.5` at distance
  `r` from the contact, in units of the sphere's radius.

### Twisted, displaced or stretched shapes too dark in the preview

- **Symptom:** open faces of a box twisted 90 degrees per unit got 42 to 50% of the ambient
  light.
- **Cause:** these nodes divide the distance to keep it safe to march. The occlusion taps read
  a short distance as something nearby.
- **Fix:** `SdfHit.near` carries the distance before that scaling, and the tap uses
  `min(near, d / slope)`, with the slope measured by the normal taps. Codegen tracks `near`
  only in scenes that call `EmitContext.scalesDistance()`.
- **How to spot it next time:** set the sun's strength to 0 and divide the pixel with AO
  Strength 1 by the same pixel with 0. An open face should read about 1.
- **What didn't work:**
  - Dividing by the slope alone lightens smooth-union fillets, whose slope is below 1 too.
  - Carrying the scale instead of the distance draws bands where the nearest shape changes.
- **Cost:** timed in alternating GPU dispatches, with the old code a second time as a control.
  About 9% per evaluation where it's used and none where it isn't. The frame stats in the app
  were too noisy to see it.

## Inspecting generated shaders

- `window._debug.compileDocument(_appstate.document)` returns the compiled scene: `wgsl`,
  `messages`, `slots` and `lineNodes`.
- `node tools/validate_wgsl.mjs [file.wgsl …]` compiles WGSL in the running app, including
  a pipeline build. With no arguments it checks the codegen goldens in
  `tests/golden/wgsl/`.

## Timing the node editor

- `node tools/bench_graph_sync.mjs [--runs N]` times how long the node editor takes to build a
  60-node graph, laid out with `arrangeNodes()`. `medianSyncMs` is the blocking call;
  `medianMs` adds 30 frames, so about 500 ms of it is waiting at 60 Hz. The machine's speed
  can double between runs a few minutes apart, so only compare builds by alternating them.

## Scripting the app over CDP

- The renderer recompiles only after input events and kicks, so a change made from a script
  shows nothing, including its warnings, until `_debug.kickRender()`.
- A script that sends synthetic pointer events and a `click` can press a path.ux button
  twice. Use `Input.dispatchMouseEvent` to test what a click does.

## Inspecting the renderer

- `_debug.renderStats()` reports the loop state, the compile state and per-view progress:
  stage, scale, samples, frame time and the cost estimate.
- `_debug.kickRender()` wakes the loop.
- `_debug.gpuDevice().destroy()` simulates device loss.
- Debug View in the Render panel has two modes:
  - **Steps** shows march cost; red means the march ran out of steps.
  - **Normals** shows surface normals.
- `await view.readPixel(x, y)` reads a pixel's accumulated value and sample count, plus
  its tile's epoch.

### A hidden path.ux setting leaves its label, or never comes back

- **Symptom:** hiding a widget returned by `c.prop()` leaves its label visible. Hiding a column
  around it works once, but after showing the column again the setting is gone.
- **Cause:** `prop()` returns the inner widget, not the one with the label. And the label
  widget's `setCSS` copies the inline `display` of its parent, so it copies a `none`. Clearing a
  container's inline `display` also breaks it, because path.ux sets `flex` there.
- **Fix:** put the setting in a column inside the column that's hidden, and switch the outer one
  between `none` and `flex` (`kindProp` in `src/editors/render_editor/render_editor.ts`).
- **How to spot it next time:** log the inline `style` of the widgets inside the hidden one.

### Path tracing: a smooth floor is dark near the horizon

- **Symptom:** reflections at 1° or 2° over a plane lose much of their light. Everything else,
  including furnaces at steeper angles, looks right.
- **Cause:** a ray that leaves a plane at angle a gains only a factor 1 + 0.9 sin(a) of height per
  step, so it runs out of steps, and rays that do count as blocked.
- **Fix:** later rays get more steps and overstep (plan 0005, Results).
- **How to spot it next time:** `node tools/path_check.mjs -v "white surface"`. Counting exhausted
  rays as misses is not a fix: closed rooms leak.

### Path tracing: checking a claim about the renderer

- `tools/path_check/gpu.mjs` renders small images with the app's own kernels: `job()` takes a
  scene in WGSL and a `patch` that edits the kernel's text, `run()` returns the mean image, the
  denoised one and the evaluations per sample. Compare variants in rotating order, with a
  control, since other programs share the GPU.
- Run one GPU job at a time, and keep submits under 150 ms. The GPU process has crashed with two.

### Keys, colors or tooltips are wrong only after opening a file

- **Symptom:** Ctrl+Z does nothing, scrollbars are white, or a tooltip shows by itself over the
  File menu. A new document is fine.
- **Cause:** three things about screens read from a file. `AppScreen` has no STRUCT of its own, so
  they come back as path.ux's plain `Screen`, without our keymap. Reading one detaches its
  `globalCSS` element. And any new screen takes the mouse to be at 0, 0 until it moves.
- **Fix:** `AppState.installScreen` sets the keymap, puts `globalCSS` back and carries the mouse
  position over.
- **How to spot it next time:** `_appstate.screen.tagName` is `PATHUX-SCREEN-X` after a load and
  `IMPLICIT-SCREEN-X` before. Test screen features on both.

### A check that can't fail

- **Symptom:** a test script reports success while a screenshot shows the problem.
- **Cause:** seen several times in one session: a tag name that was guessed (a count of 0 looks
  like a pass), `|| true` left in, a baseline that failed for another reason, and a value edit
  meant to force a shader build (values live in the params buffer and don't).
- **How to spot it next time:** make the check fail once on purpose, run deliberate-bug comparisons
  on the unmodified code too, and look at the screenshots.

### Vector and color inputs go back to their defaults

- **Symptom:** after opening a file, undoing some tools (New Material, for one) or Duplicate
  Material, every vector and color typed into a node input is the default again. Numbers are fine,
  and so are a node's own settings, such as Transform's Rotate.
- **Cause:** path.ux's `Node._loadSockets` keeps `sock.getValue()`, copies the definition's default
  over the property and puts the kept value back. For a vector, `getValue()` is the property's own
  object, and `VecPropertyBase.copyTo` writes into it, so the kept value is overwritten as well.
- **Fix:** joeedh/path.ux#22. Until that was merged, `Vec3SocketBase.getValue` returned a copy. The
  bytes in a saved file were always right, so a file that wasn't saved again after being opened has
  lost nothing.
- **How to spot it next time:** `tests/node_values.test.ts` gives every input of every node a value
  of its own and sends it through a file, a snapshot and a duplicate. The earlier round-trip tests
  only looked at a few numbers.

### A heavy scene accumulates several times slower than the GPU could

- **Symptom:** the GPU is busy for about 9 ms of each frame with 1,024 pixels or fewer. The cost per
  megapixel looks high, and differs from load to load.
- **Cause:** a dispatch takes a while however few pixels it has, as long as its longest path. An
  estimate in ms per pixel from a small dispatch is too high, so the next one is as small.
- **Fix:** `DispatchSize` doubles the size at rest as long as that takes less than 1.4 times as long.
- **How to spot it next time:** log pixels and time of each dispatch (wrap `RenderView.afterSubmit`),
  force other sizes, and compare the wall time per megapixel. Use random places in the image: small
  dispatches from the top only see the sky. Keep the graph UI out of it.

### An edit in a graph editor does nothing

- **Symptom:** a key, a menu entry or a drop has no effect, and the console is empty.
- **Cause:** the delegate refused the edit. `FamilyDelegate` refuses what doesn't belong in the
  graph, and path.ux refuses edits in a group instance and on a group's Input and Output nodes.
  Until phase 7 the reason wasn't shown anywhere.
- **Fix:** the header shows `view.lastRefusal` until the next press.
- **How to spot it next time:** read `view.lastRefusal` right after the edit, or call
  `view.delegate.check(view.graphContext, edit)` with the edit. A later accepted edit in the same
  gesture clears `lastRefusal`.

### The Group panel of a split editor refuses every edit

- **Symptom:** after splitting a graph editor while a group's definition is open, the new editor's
  Group panel adds and removes no sockets.
- **Cause:** `NodeEditor.copy()` gives the new editor its graph and level before `init`, so the
  panel was built while the view had no context, and nothing built it again. The fields that
  `GraphEditor.init` set after `super.init()` were also missing at that point.
- **Fix:** path.ux builds the panel after the view is initialized (PR #24), and `GraphEditor` sets
  the view's fields before `super.init()`.
- **How to spot it next time:** split the editor inside a group and use the copy, not the original.
  A field of the view that a copy needs has to be set before `super.init()`.

### Path Trace does nothing, and enum menus list numbers

- **Symptom:** the Mode, Tonemap and Debug View menus list "0", "1" and so on next to the names.
  Picking Path Trace leaves the preview on.
- **Cause:** a numeric TypeScript `enum` also maps each number back to its name. path.ux took those
  entries as values, so the menu offered them, and a pick stored `"PATH_TRACE"` in `mode`, which
  the renderer doesn't read as path tracing.
- **Fix:** path-controller's `stripEnumReverseMapping`, which `EnumProperty` applies to the enums
  that `st.enum` gets.
- **How to spot it next time:** `typeof _appstate.document.renderSettings.mode` is `"string"`, or the
  path's `prop.values` has number keys.

### A subsurface plane is 5% too bright, or a white one 7% too dark

- **Symptom:** under the sun, a plane with Subsurface 1 and a base color of 0.9 rendered 0.95
  (0.64 for 0.6). After a first fix, a white subsurface ball in a white sky was 7% dark.
- **Cause:** the cap on a walk's length. Walks that reach it are deep (about 18 mean free paths).
  Treating them as plain diffuse at their entry credited each with its full albedo, where it
  would have returned 0.2 of its weight on average. Dropping them lost all of a white surface's
  deep walks instead, since a surface that doesn't absorb returns all of them. Separately, the
  walk's exit threshold and start depth scaled with the camera distance, so a radius of 0.02
  rendered 13% dark.
- **Fix:** a walk at the cap comes out at its entry, weighted by diffusion theory's
  `exp(-depth sqrt(3 (1 - albedo)))`. The exit threshold is at most 0.02 of the mean free path.
- **How to spot it next time:** `node tools/path_check.mjs -v subsurface` prints each case. A CPU
  simulation of the walk (a half-space, cosine entry, isotropic scattering) agrees with the
  uncapped walk to 0.5%, so a gap that it doesn't show is in the kernel's bookkeeping.

### A picture from a script shows the scene before, or is black

- **Symptom:** a script that changes the document and takes a screenshot gets the old scene, or a black image. Nothing fails.
- **Cause:** "all samples are done" can be true of the wrong thing.
  - The view still has all its samples of the old scene until the new pipeline is live and it starts over.
  - Views count samples on the CPU. After a device loss or a refused allocation they still reach the target.
- **Fix:** `src/render/offscreen.ts` draws with its own views once the live pipeline has the new hash, and fails when the
  device is lost or an error scope catches something. Use `node tools/scene.mjs shot` for pictures of scenes.
- **How to spot it next time:** compare the hash of the picture's pipeline (`scene.live.hash`) with
  `_debug.compileDocument(document).hash`, and look at the picture instead of only the exit code.
