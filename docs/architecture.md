# Architecture

How the code is organized now. The plans in `docs/plans/` are the record of why, and of what was
tried. `CLAUDE.md` has the rules and the commands.

## Overview

```
Document (graphs, materials, groups, settings)
   |  compileDocument()            src/graph/codegen
   v
CompiledScene (WGSL, parameter slots, messages)
   |  Scene, PipelineCache         src/render
   v
pipelines + parameter buffer
   |  Renderer -> View per canvas
   v
tiled dispatches -> accumulation -> denoise -> display
```

- An edit changes the Document. The next frame compiles it again, which takes a few milliseconds.
- If the generated code is the same, only the parameter buffer is rewritten. Values are parameters,
  so dragging a slider doesn't build shaders.
- If it differs, pipelines are built in the background and the old ones keep rendering.

## Layers

| Directory | What's in it | Needs a DOM |
|---|---|---|
| `src/core/document/` | the saved model | no |
| `src/core/file/` | file format, undo snapshots, New, Open and Save, the modal dialog | partly |
| `src/core/` | `AppState`, context, screen, menus, undo base class, tools | partly |
| `src/graph/` | sockets, node classes, expression language, codegen | no |
| `src/render/` | renderer, views, scheduling, kernels, denoiser | no, but needs a GPU |
| `src/editors/` | the three editors | yes |
| `src/scene_lang/` | the scene language: text to Document; run by `tools/scene.mjs`, not in the app | no |
| `src/samples/` | the sample list; builders for `samples/*.implicit` that the app doesn't bundle | no |
| `src/theme/` | the path.ux theme and icons | yes |
| `extern/path.ux` | UI library, data API, tools, node graph model and editor (submodule) | partly |

Code that tests import uses `src/pathux_core.ts`, the part of path.ux that works without a DOM.

## The document

- `Document` holds the implicit graph, the materials (each with a shader graph), the groups, and the
  render settings. It's one block in the file and one snapshot in undo.
- The window's layout, the cameras and the graph views' pan and zoom are the file's other block.
  They aren't undone.
- A class name in a file that no longer exists becomes a placeholder (`unknown_class.ts`,
  `src/graph/missing.ts`), so the file still opens and keeps the data.

## Undo

- Graph edits use path.ux's own graph tools.
- Tools that change more than one graph or the material list are `DocumentToolOp`s, which keep a
  snapshot of the whole document.
- `AppState.undo` and `redo` wait for pending group work first.
- File operations are not tools. They wait until nothing is pending (`AppState.quiet`), block input
  with a modal dialog, and swap the document without waiting in between.

## Codegen

- Each node class has `emit(ctx)`, which returns WGSL expressions for its outputs. `EmitContext`
  hands out temporaries, parameters and child evaluations.
- A node that evaluates its child at another point (`ctx.sdfAt`) gives that child a WGSL function of
  its own. Everything else is inlined.
- Codegen walks the expanded graph, so each group instance is compiled separately, and reads values
  through to the group's definition.
- Every distance must be 1-Lipschitz. A node that has to scale its distance down to get there calls
  `ctx.scalesDistance()` and keeps the unscaled one as `SdfHit.near`.
- `CompiledScene.hash` covers the code but not the values or positions.
- `codegen/bounds.ts` tracks how each shape-graph value changes over space (plan 0009): a slope
  bound `L` and a magnitude bound `M`, relative to the scope's point. They're CPU thunks over the
  props, so they never depend on the point, and each Displace packs its two into one parameter
  that's refreshed on every upload.
  - A node gives rules with `bounds(ctx)`; one without them gets "steady" when nothing feeding it
    changes over space (`readsPoint` and the inputs), and "unknown" otherwise.
  - Displace divides by `1 + L` near the surface, and uses `d ± M` far from it, where it doesn't
    evaluate the Amount at all: the Amount is in a function of its own
    (`EmitContext.inputFunction`). With `L` unknown it falls back to Steepness and warns.
  - A shape node warns about a changing value on an input outside its `varyingInputs`.
  - `expr/bounds.ts` does the same for an Expression's script, rule by rule over the checked
    program. Vectors use the Euclidean norm, and a component-wise function with derivative at most
    `c` has slope `c·L`.
- **Gradients** (`docs/plans/0008-autodiff.md`) work by forward-mode automatic differentiation.
  - A node lists inputs in `gradientInputs` and calls `ctx.gradient(name)`. The codegen
    (`codegen/dual.ts`) emits that input's subtree as dual numbers: `D1`–`D4` structs holding a
    value and its derivative with respect to world position.
  - Nodes differentiate themselves in `emitDual(ctx)`. Expressions are differentiated by the
    expression language (`expr/dual.ts`), with one helper per built-in (`codegen/dual_prelude.ts`).
  - Only nodes that read the point need duals. A node says so with `readsPoint(ctx)`, and
    everything downstream of one counts as varying. Constant subtrees stay plain and are lifted.
  - A node that some gradient needs is emitted in dual mode only. Plain requests for it read
    `.v`, so its code runs once.
  - Nothing dual reaches the module unless a gradient is asked for. Gradients exist only in
    materials so far. Bump and Gradient (`nodes/shader/bump.ts`) are the nodes that ask.
  - Noise nodes differentiate through their gradient twins, `_grad` functions beside each noise
    function that return the value and its gradient in noise space (`nodes/noise/dual.ts`).
  - The local point's dual is `D3(si.Plocal, si.J)`. The kernels estimate `J = ∂Plocal/∂P` from
    their four normal taps, and set it to 0 across a seam (`local_jacobian` in
    `kernels/common.ts`). They do this only when the module's `LOCAL_JACOBIAN` is true, which
    `DualWgsl.local()` sets.
  - `tools/dual_check.mjs` checks every helper on the GPU against finite differences, and
    `tools/noise_check.mjs` every gradient twin.
- **Shading normals.** `Surface.normal` is the normal to shade with. Both kernels sanitize it in
  `shading_normal`. The BSDF works in its frame, while ray offsets, shadows, AO and the denoiser's
  guide keep the geometric normal. A path whose next direction is below the geometric surface ends.
- **Subsurface scattering** (plan 0011). `Surface` has `subsurface` and `sss_radius`.
  `bsdf_make` splits the diffuse lobe into Lambert and a subsurface lobe (`Bsdf.sss`, `p_sss`).
  The path kernel takes that lobe by a random walk through the SDF's inside, as a fourth phase
  (`PH_WALK`) of its one `sdf_root` loop: steps of 0.9 of `-d`, isotropic scattering, and the
  single scattering albedo that van de Hulst's inversion gives for the base color. The walk comes
  out as a Lambert vertex with albedo 1 and the entry's depth, so it costs no bounce.
  - The walk's own random numbers come from a private stream, seeded by one `rnd2` pair.
  - `sss_radius` is a vec3. When its channels differ, each walk is for one channel picked at random,
    with that channel's radius and albedo, and carries three times the weight in it and none in the
    others. Equal radii skip this.
  - At 400 evaluations a walk is deep (about 18 mean free paths), and it comes out at its entry,
    weighted by what diffusion theory says still returns.
  - The prelude's `SUBSURFACE` is true only when a Principled node has a subsurface weight above 0
    or linked (`EmitContext.usesSubsurface`). Otherwise the walk compiles out. The flag also adds
    `SSS_ITERATIONS` to `maxIterations`, through `LivePipeline.sss`.
  - The preview kernel only wraps the sun's light (`SSS_WRAP`).
  - `tools/path_check.mjs` checks that a subsurface plane under the sun returns its color, and that
    a white one in a white sky disappears.

## Scene language

`src/scene_lang/` compiles the text of a scene to a Document (guide: `docs/scene-language.md`, design:
`docs/plans/0012-scene-language.md`).

- `parser.ts` makes statements. After a syntax error it goes on with the next statement, and the one that
  failed still defines its name, so uses of it aren't reported too.
- `names.ts` makes a function for each listed node class, from its sockets and properties.
- `eval.ts` runs the statements and `expressions.ts` works out values. Loops, `fn` calls and math happen here, and
  what's left is a graph of `NodeCall`s. A value that failed is `ERROR`, which never causes another message.
- `bind.ts` checks and converts each argument, because properties silently ignore a value of the wrong kind.
- `fields.ts` builds up math on values only the shader knows. `script.ts` writes it as the script of one Expression
  node. The Expression checker decides the types.
- `groups.ts` turns a group's parameters into function arguments. A group's body is evaluated once, with the outputs
  of its Group Input node as the parameters. A parameter that fills a node's setting is a `SettingUse`, which
  becomes an exposed setting.
- `lowering.ts` makes one node for each `NodeCall` in a graph, and a definition for each group on first use. It keeps
  a map from nodes to the text. A node inside an instance is found through the group's definition.
- `use.ts` makes functions of the groups in a saved file, and copies them in with their groups and materials.
- Every `Range` names its file, so messages about imports point into them.
- `check.ts` runs the codegen and puts its messages on the text through that map.

`tools/scene.mjs` calls `SceneTool` in the running app (`src/core/scene_tool.ts`, `_debug.scene`) over CDP:

- Pictures come from `src/render/offscreen.ts`, which has a `SceneManager` and `RenderView`s of its own, so the open
  document isn't touched. Its loop doesn't use animation frames, because those stop in a hidden window.
- `FileIO.show` opens a scene without a dialog. It refuses when that would lose edits, which it tells by
  `documentContent` (`src/core/file/content.ts`): what a document draws, without node positions, settings and counters.

## Noise

- The noise nodes live in `src/graph/nodes/noise/`, one file per family of kinds, and most of them
  work in both graphs. Each lattice noise has a value function and a gradient twin
  (`NoiseSample`), for automatic differentiation (plan 0008).
- Every noise that the shape graph offers has a proven slope bound (`BASIS_SLOPE`, the wavelet
  tile's bound), from `tools/noise_bounds.mjs`, which the codegen's bound tracking uses.
- Gabor, Spot and Eroded noise are materials only: their bounds are too loose to march by.
- Wavelet noise reads a 32³ tile, built once on the CPU and bound at group 0, binding 8 of every
  trace pipeline (`WAVELET_DECL`).
- Rock Detail is SDF fBm: lumps added with distance operations only, so it stays a true distance.
- A loaded node takes its props' items and texts from its definition (`AppNode.refreshProps`),
  so old files offer new enum items.

## Rendering

- `Renderer` owns the frame loop. It sleeps when every view is done and wakes on input or a kick.
- `View` renders one canvas. It has two stages: a low stage at reduced resolution while things
  change, and a full stage that accumulates samples.
- At the Half resolution setting the view's `width` and `height` are half the canvas's, rounded
  up, and nothing else in the view knows. Only the display pass does: it reads the full region
  bilinearly at half the canvas coordinates (`opts.y` is the canvas pixels per traced pixel),
  leaving out taps that have no sample yet (plan 0011).
- Work is split into tiles so that no dispatch is long enough to freeze the desktop.
  `schedule_model.ts` estimates the cost per pixel from GPU timestamps and picks the tile and scale.
  Tiles are taken in a scattered order, so that each dispatch costs about the same.
- A dispatch costs a fixed amount on top of its pixels, so small ones waste the GPU. Once nothing
  has changed for a moment, `dispatch_size.ts` doubles a kernel's dispatches while that stays
  efficient and within a larger budget (`docs/plans/0007-dispatch-cost.md`).
- `Warmup` measures the preview kernel out of sight before a path traced view moves with it.
- `pipeline_cache.ts` builds kernels per scene and reports their state.
- The denoiser is an edge-avoiding filter guided by normals, depth and albedo, run once at the end.

## Editors

- Each editor is a path.ux `Area` in `src/editors/`, with its panels from `definePanels`.
  - The Render editor owns its camera and registers a view with the renderer while it's shown.
  - The two graph editors share `GraphEditor`, a subclass of path.ux's `NodeEditor`. They differ in
    the graph they show and in their family.
- `GraphEditor` binds the view to the document's graph again when the document or the graph's path
  changes. It also builds the Node panel (`node_properties.ts`), puts the compiler's messages on the
  frames (`node_badges.ts`), and shows the group designer inside a definition.
- `FamilyDelegate` wraps path.ux's delegate and refuses what doesn't belong in the graph: nodes of
  the other family, output nodes inside a group, group sockets of other types, and links that close
  a loop. The Add menus, Replace… and the socket menus offer only what it accepts, through path.ux's
  `nodeItems` and `socketTypes`.
- path.ux refuses on its own to delete, replace or duplicate a group's Input and Output nodes.
- The header shows why the last edit was refused (`view.lastRefusal`), until the next press.
- Value editors on the nodes are built a few per frame, near the view (`lazyEditors`), so a large
  graph opens without a long wait.

## Files on disk

- `FileIO` (`file_io.ts`) is the logic and has no DOM: what's open, what's dirty, and which
  questions to ask. `app_files.ts` gives it the real dialogs, keys and window.
- "Dirty" compares the document's bytes with those at the last save.
- Saving writes a temporary file and renames it over the old one.

## Tests and tools

| What | Checks |
|---|---|
| `pnpm test` | everything without a GPU, including the renderer on a fake one (`tests/render_sim.test.ts`) |
| `tests/golden/` | schema, generated WGSL and the Lipschitz scenes; `UPDATE_GOLDEN=1` rewrites them |
| `tests/fixtures/` | old files; never regenerated |
| `node tools/validate_wgsl.mjs` | the generated WGSL compiles on the GPU |
| `node tools/lipschitz_check.mjs` | every node's distance is safe |
| `node tools/noise_check.mjs` | the noise functions |
| `node tools/noise_bounds.mjs` | the noises' slope bounds, and that nothing jumps (CPU, no app needed) |
| `node tools/path_check.mjs` | the path tracer, reflection model and denoiser |
| `node tools/smoke_samples.mjs` | every sample renders in both modes |
| `node tools/time_samples.mjs` | each sample's codegen, pipeline build and GPU time |

The `tools/` checks need the app running.
