# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project rules

- The project spec is in `prompt.txt`.
- Always write tooltips. In path.ux's datapath controller system, that means setting a
  `description` on every controller path definition.
- Split source files once they pass 25 KB, following the splitting guidance in the default
  rules below. This overrides the 35 KB limit in the default rules below.

## Commands

See `docs/setup.md` for first-time setup (submodule, path.ux install).

- `pnpm build`: esbuild bundle to `dist/app.js`. `pnpm watch` rebuilds on change.
- `pnpm typecheck`: `tsc --noEmit` with TypeScript 7.0.2. This also checks the path.ux
  sources we import.
- `pnpm lint`: lintrix. `pnpm test`: Vitest; run one file with
  `npx vitest run tests/<name>.test.ts`.
- `pnpm check`: typecheck, lint and test together.
- `node tools/scene.mjs check file.scene`: compiles a scene written in the scene language, without
  the app. `save` writes an `.implicit` file, and `functions` lists what a scene can call. While the app is
  running, `shot file.scene --out image.png` draws a scene off screen, `run` opens it in the app and `probe`
  gives the distance at points. Without arguments it lists every option.
- `pnpm launch`: builds, then runs NW.js with CDP. Drive the app with
  `node tools/cdp.mjs eval|shot|logs`.

## Architecture

`docs/architecture.md` describes the code as it is now. The design and its rationale are in
`docs/plans/0001-initial-architecture.md`. Read it before changing codegen, rendering, the file
format or undo.

- `extern/path.ux` is a git submodule. Import it only through `src/pathux.ts`, the full
  barrel, which needs a DOM, or `src/pathux_core.ts`, the headless subset: data API, tool
  system, nstructjs, vector math and the graph model. Code that unit tests import uses
  `pathux_core`. Both share module instances. Never install a second nstructjs.
- `src/core/document/` holds the saved model (`Document` and its parts). `src/core/file/`
  holds the file format, undo snapshots and the unknown-class placeholder.
  `src/core/undo.ts` has `DocumentToolOp`, the snapshot-undo base for tools that edit
  the Document.
- `samples/*.implicit` are written by `node tools/make_samples.mjs` from `src/samples/scenes.ts`,
  which the app doesn't bundle. `node tools/smoke_samples.mjs` renders them all in the running app,
  and `node tools/time_samples.mjs` times them. A new struct class changes every sample's embedded
  schema, so regenerate them after adding one. Never regenerate `tests/fixtures/`: they stand for users' old files.
- `src/core/file/file_io.ts` has New, Open and Save, headless. They are plain functions and not
  ToolOps on purpose (`docs/plans/0006-polish.md`). `app_files.ts` connects them to the dialogs,
  keys and window; `src/core/menus.ts` has the menu bar.
- Struct names (`implicit.*`) are permanent once a file has been saved.
  `tests/golden/schema.txt` catches renames; regenerate it with `UPDATE_GOLDEN=1 pnpm test`
  only for intentional, migration-safe changes.
- `src/core/app.ts` holds `AppState`, a subclass of path.ux's `simple.AppState`, and builds
  the default screen. `src/core/context.ts` holds the context class.
- `src/editors/` has one directory per editor. Each editor is a path.ux `Area`, registered
  with `simple.Editor.register` and given dock panels through `definePanels`.
- `src/render/` holds the WebGPU code. The design is in
  `docs/plans/0003-nodes-and-preview.md`.
  - `gpu/device.ts` owns the single shared `GPUDevice`.
  - `renderer.ts` runs the frame loop, handles device loss, and owns the views.
  - `scene.ts` compiles the Document and builds pipelines.
  - `view.ts` holds one canvas's tiled accumulation and display.
  - `offscreen.ts` draws pictures for `tools/scene.mjs` (through `src/core/scene_tool.ts`), without touching what's open.
  - `warmup.ts` measures the preview kernel before a path traced view moves with it.
  - `schedule_model.ts` holds the cost model and tile picking, headless and unit tested.
    `dispatch_size.ts` sizes the dispatches while nothing moves (`docs/plans/0007-dispatch-cost.md`).
  - `kernels/` has the two trace kernels (`preview.ts`, `path.ts`), what they share
    (`common.ts`, `bsdf.ts`), and the display and denoiser shaders.
  - `pipeline_cache.ts` tracks which kernels are built, building or failed for a scene.
  - `denoise.ts` runs the denoiser. The path tracer's design is in
    `docs/plans/0005-path-tracer-and-denoiser.md`.
- After changing `view.ts`, `warmup.ts` or the scheduling, `tests/render_sim.test.ts` is the test
  that matters: it runs the renderer on a fake GPU (`tests/sim/fake_gpu.ts`).
- After changing a kernel, run `node tools/path_check.mjs` and
  `node tools/validate_wgsl.mjs --kernel` while the app is running.
- `src/graph/nodes/implicit/` holds the implicit node set. Every node must stay
  1-Lipschitz: check new nodes with `node tools/lipschitz_check.mjs` while the app is
  running. Its scenes are `tests/golden/lip/*.wgsl`. A node that scales its distance
  down to get there calls `ctx.scalesDistance()` and passes the unscaled one as `SdfHit.near`.
- `src/graph/nodes/shader/` holds the shader node set.
- `src/graph/nodes/noise/` holds the noise nodes of both graphs and their WGSL; Rock Detail is in
  `nodes/implicit/rock.ts`. The design is in `docs/plans/0009-noise.md`. After changing the noise
  WGSL, run `node tools/noise_bounds.mjs --check` (CPU, about a minute: the slope bounds and the
  searches for jumps) and `node tools/noise_check.mjs` while the app is running.
- Gradients use dual numbers (`docs/plans/0008-autodiff.md`). Every shader-family and
  both-family node that can vary needs its own `emitDual`, and `tests/dual.test.ts` checks
  this. After changing `src/graph/codegen/dual_prelude.ts`, run `node tools/dual_check.mjs`
  while the app is running.
  A node that reads the point overrides `readsPoint`, or gradients treat it as constant. A new
  noise needs a `_grad` twin, checked against central differences by `tools/noise_check.mjs`.
- `src/graph/` is the node-graph layer, headless so tests can import it. It holds:
  - `sockets.ts`: the app socket classes and the coercion table
  - `base.ts`: `AppNode`, with each node's family and `emit()` codegen hook
  - `nodes/`: the node types
  - `expr/`: the expression language
  - `codegen/`: graph-to-WGSL compilation
  - `missing.ts`: placeholders for removed classes
  The design is in `docs/plans/0002-graphs-and-codegen.md`.
- `src/editors/graph_editor/` is the shared base of the two node editors, plus
  `FamilyDelegate`, which keeps each graph to its family.
- After changing a node's sockets, settings or tooltips, regenerate `docs/node-reference.md` with
  `UPDATE_GOLDEN=1 npx vitest run tests/node_reference.test.ts`. Keep `docs/user-guide.md` current.
- Codegen goldens live in `tests/golden/wgsl/`. Regenerate them with
  `UPDATE_GOLDEN=1 pnpm test`, then check them on the GPU with
  `node tools/validate_wgsl.mjs` while the app is running.
- `src/scene_lang/` holds the scene language, text that compiles to a Document. It's headless, and the app
  doesn't bundle it. The guide is `docs/scene-language.md`, the design
  `docs/plans/0012-scene-language.md`, and `scenes/` has examples. Its functions come from the node
  classes, so after adding or changing a node, regenerate `docs/scene-functions.md` with
  `UPDATE_GOLDEN=1 npx vitest run tests/scene_lang.test.ts`.
- `src/theme/` holds the path.ux theme file and the dark icon sheet.
- Build settings in `buildtools/config.mjs` are load-bearing for path.ux: `keepNames`,
  `treeShaking: false` and the `external` list. Don't change them casually.

<!-- default-rules:start (generated by the create-claude-md skill; edit Project rules instead) -->
## Default rules

### Code comments

- Ordinary code comments (not doc comments) are at most 5 lines.
  - Exception: about one longer comment per 200 lines of code is allowed, for things like a
    section overview or an explanation of a tricky algorithm.
- Doc comments (docstrings, JSDoc, Doxygen, `///`, and the like) have no length limit.
- Math-heavy comments (derivations, formulas, numerical reasoning) have no length limit.
- Temporary comments have no length limit, but must start with `CLAUDENOTE:` so they can be
  found and stripped later (`grep -rn "CLAUDENOTE:"`).

### Documentation and plans

- Documentation goes in `docs/`.
- Plans go in `docs/plans/` and must be committed to the repo, not left in a scratch folder
  or only in the conversation.
- Pressure-test every plan before implementing it, which means trying to falsify it. Always
  do this in a fresh subagent: give it the plan and the code, but not your reasoning, so its
  attempt is not anchored on the author's view. Tell it to:
  - List the claims the plan depends on (about the code, the data, performance, APIs) and
    try to prove each one false: read the code, run a quick experiment, or find a
    counterexample.
  - Construct concrete inputs or scenarios that would make the plan fail.
- Record in the plan file which claims survived, which broke, and how the plan changed.
- Keep a running debugging guide in `docs/debugging.md`. When a bug takes real effort to
  track down, add an entry: symptom, cause, fix, and how to spot it next time.

### File size

- When a source file grows past 35 KB, split it into smaller files.
- Split along real boundaries of responsibility, and give the pieces a subdirectory structure
  that reflects them (for example `parser/lexer.ts`, `parser/ast.ts`), not `foo1.ts` and
  `foo2.ts`.
- Generated files, vendored code, lockfiles, and data files are exempt.
<!-- default-rules:end -->
