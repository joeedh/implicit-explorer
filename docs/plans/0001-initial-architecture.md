# Plan 0001: Initial architecture

Status: revised after the pressure test (see the last section). All seven
phases are done. Results of phases 1 and 2 are in the sections at the end, and those of the others
in plans 0002 to 0006.

## Goal

A desktop app for building ray-marched implicit surfaces (SDFs) in a node graph and rendering
them in real time. The spec is in `prompt.txt`. Where the spec says "exporting", that is a
typo: the app is for real-time rendering.

- **Editors:** an implicit function graph, a shader graph and a render canvas, each with dock
  side panels, inside path.ux's subdividing screen.
- **Rendering:** an interactive preview (direct sun, soft shadows, AO, emission) and a
  progressive path tracer. Both accumulate samples up to a configurable count, and the
  path tracer then applies a denoiser.
- **Shader graphs** compile to WGSL. Both graph families include an expression node.
- **Files** save most settings per file, store node groups inside the file, and embed the
  nstructjs struct scripts for migration.

Out of scope for this plan:
- export of any kind
- group libraries shared across files
- textures and image inputs
- surface opacity and transmission
- animated `time`, which would stop accumulation from ever converging

## Stack and repo layout

### Toolchain

- **TypeScript:** `typescript@7.0.2`, the native compiler, used for `tsc --noEmit`. This is
  the exact version native lintrix accepts for type-aware rules (fastlint
  `tsgo/client.cc:17`); `@typescript/native-preview` is not detected.
- **tsconfig:** it can't be stricter than path.ux's, because `tsc` checks the path.ux sources
  we import (`noUncheckedIndexedAccess` alone gives 1408 errors in path.ux). Start from
  `extern/path.ux/example/tsconfig.json`.
- **pnpm 12.** This pnpm ignores `pnpm.onlyBuiltDependencies`, so build scripts are allowed
  in `pnpm-workspace.yaml` with `allowBuilds: { nw: true, esbuild: true }`, as
  `coredcc/apps/testapp` does.
- **esbuild.** Copy the full option set from `pigment-painter/buildtools/config.mjs`:
  - `bundle`, `format: "esm"`, `platform: "browser"`, `target: "es2022"`
  - `keepNames: true` and `treeShaking: false`. Both are load-bearing: registrations are
    side effects, and struct and node names come from `cls.name`.
  - `jsx: "transform"`, `jsxFactory: "jsx"`, `jsxFragment: "Fragment"`
  - `external: ["fs", "path", "electron", ...]`, using pigment-painter's full list (it also
    has marked, parse5 and diff). Without `electron`, bundling fails on
    `child_process`.
- **NW.js:** the `nw` package (SDK flavor) as a devDependency.
- **lintrix:** from npm, configured in `lintrix.config.json`:
  - `extends: ["lintrix:recommended"]` and `project: "tsconfig.json"`
  - `ignores: ["extern/**", "node_modules/**", "dist/**"]`
  - `.lintrix.native.json` is gitignored.
  - Under WASM, type-aware rules don't run. `docs/setup.md` explains how to put a native
    `lintrix.exe` on PATH.
- **Vitest:** copy path.ux's accessor-lowering plugin. Codegen tests import
  `extern/path.ux/scripts/graph` directly, not the full barrel.

### path.ux and nstructjs

- **path.ux** is a git submodule from `https://github.com/joeedh/path.ux.git` at
  `extern/path.ux`.
  - Setup is `git submodule update --init --recursive` (its own path-controller submodule),
    then `pnpm --dir extern/path.ux install`.
  - The first install downloads Electron and the NW SDK and switches to pnpm 10.30.3. The
    setup notes in `docs/setup.md` should warn about this.
  - All imports go through one re-export file, `src/pathux.ts`. The graph model is only
    exported as the `nodegraph` namespace.
- **nstructjs** comes only through path.ux's re-export, so there is exactly one copy.
- **Upstream path.ux changes** go in path.ux PRs, not in-tree patches. Needed so far:
  - an items/filter hook for the context-menu "Replace…" (`nodegraphview.ts:1434`)
  - a socket-type filter for the Group Designer

### Source layout

Tentative. The 25 KB limit splits files further.

```
src/
  main.ts              bootstrap: icon manager, theme, AppState, screen
  pathux.ts            single re-export of extern/path.ux
  core/                context, app state, document, ToolOp base (undo), file I/O, versioning
  graph/
    sockets/           app socket types + WGSL coercion table
    expr/              expression language: lexer, parser, type checker, WGSL emitter
    implicit/          implicit-function node types
    shader/            shader node types
    families.ts        family tags, delegate, filtered add menus
    codegen/           graph flattening, scopes, WGSL emitter, param layout, structural hash
  render/
    gpu/               device init/limits/loss, explicit pipeline layout, buffers
    wgsl/              hand-written WGSL (tracing, BSDF, sky, denoise, tonemap, packing)
    renderer.ts        per-editor progressive renderer
    scheduler.ts       global frame budget across editors
  editors/
    implicit_editor/   NodeEditor subclass + panels
    shader_editor/     NodeEditor subclass + material picker + panels
    render_editor/     canvas Area + camera ToolOps + panels
  theme/               path.ux theme file
nwjs/                  launcher (CDP port 0, profile per worktree), window.html
tools/                 cdp.mjs client (eval, screenshot, logs)
```

## Document model

- **`Document`** is the root data object. It holds:
  - `implicitGraph : pathux.Graph`
  - `materials : array(Material)`. Each `Material` has a stable `id`, a name and a shader
    graph. Materials are addressed by id everywhere, including datapaths, editors and undo
    graphPaths. Array indices are never used, because deleting a material would shift them.
  - `groups : array(GroupEntry)`, where `GroupEntry { ref : string; family : string; def :
    graph.GroupDef; }`. `GroupDef` has no ref field of its own, so the entry has to carry it.
  - `renderSettings : RenderSettings`, covering mode, target samples, max bounces, denoise,
    sun, sky/ambient, exposure and tonemapper
- **The camera lives in each render editor's own STRUCT**, not in the Document. It is saved
  in the `SCRN` block like NodeEditor's pan and zoom (`nodeeditor.ts:181`). It doesn't use
  `saveUIData`, which is for throwaway widget state. Keeping it out of the Document also
  keeps it out of undo snapshots.
- **Group store seams** (`groupLoader`, `groupSaver`, `newGroupRef`) are wired to
  `Document.groups` in three places: `loadSTRUCT`, new-file creation, and wherever a
  material graph is created at runtime.
  - Group refs carry the family tag. The Group submenu, the delegate and the loader all
    check it.
- **Data API.** `nodegraph.defineGraphAPI(api)` is mounted on the app's own `DataAPI`.
  Every path definition has a `.description()` tooltip, and so does every ToolOp, node and
  area definition.

## File format and versioning

- The file is written with `nstructjs.filehelper.FileHelper`: magic `IMPX`, extension
  `.implicit`, then the embedded struct scripts, then the blocks.
  - `SCRN` holds the screen and editor state, including cameras and the material each
    shader editor shows.
  - `DOCM` holds the Document.
- **The file version is a constant in `src/core/version.ts`**, not taken from
  `package.json`.
  - It is a `{major, minor, micro}` record with minor and micro below 64, because nstructjs
    packs versions in base 64.
  - A version-string helper rejects prerelease tags.
- **Loading:**
  - Copy the bytes into a fresh `ArrayBuffer` before `FileHelper.read`. Small
    `fs.readFileSync` Buffers can sit inside a shared pool, and FileHelper reads to the end
    of the pool.
  - The file is read against its own embedded scripts, so added, removed or reordered
    fields need no migration code.
  - Removed node and editor classes go through `onUnknownClass`, which loads them as inert
    placeholder nodes.
- **Migrations:**
  - Each app node class has its own version field and overrides `getVersionSTRUCT`, because
    path.ux's inherited version would otherwise shadow the app's.
  - Value fixups go only in `migrateSTRUCT`, which runs after `loadSTRUCT`.
  - Struct names are permanent. `addStructNameMigration` crashes on structs nested in
    `array(abstract(...))`, so the plan doesn't use renames until nstructjs is fixed.
- **Golden test:** compare the embedded-scripts string against a checked-in copy, so a
  path.ux bump that renames structs or changes field types shows up in a diff.
- Files use the binary format only. JSON reads against the current struct rather than the
  embedded one.

## Undo

- **Snapshot undo.** A `ToolOp` base class whose `undoPre` snapshots the Document into a
  memory file and whose `undo` restores it, as in `path.ux/example/core/toolop.ts`.
  - Graph ToolOps and `DataPathSetOp` keep their own undo.
  - Camera ops set `UndoFlags.NO_UNDO`.
- **After restoring a snapshot:**
  1. `await resolveGroups()` before accepting input.
  2. Call `view.refreshGraph(newGraph)` on every node editor. NodeGraphView holds the old
     graph object, so it would otherwise keep showing it.
  3. Mark the render state as a structural change.
- **Before every undo and redo,** `await view.pendingResolve`, and let any in-flight
  `groupSaver` settle. This closes two races:
  - an undo inside a group definition before its async resolve finishes
  - a group save landing on the replaced Document

## Graph infrastructure

### Families

- Each node class declares a family: `implicit`, `shader` or `both`.
- A custom `NodeGraphDelegate` refuses `addNode` and `replaceNode` for a node from the
  wrong family.
- `openAddMenu` is overridden to pass a filtered item list. "Replace…" and the Group
  Designer's socket-type menu wait on the path.ux hooks listed above. Until then the
  delegate refuses forbidden picks.

### Sockets

- The app defines its own socket classes and doesn't reuse path.ux's stock `Vec3Socket`,
  which accepts Vec3→Float by averaging.
- **Types:**
  - `Float` (f32), `Vec3` (vec3f) and `Color` (vec3f, with a color picker as its default
    UI).
  - `Sdf`: an SDF evaluated at the current scope's point.
  - `Surface`: a material struct with base color, roughness, metallic, emission color and
    strength.
  - `Sdf` and `Surface` have a dummy read-only `defaultProp` with `useDefaultValue=false`,
    so no value row appears.
- **Coercions:** Float→Vec3/Color by splat, and Vec3↔Color directly. The codegen keeps its
  own WGSL coercion table, because path.ux's coercions act on JS values.

### Expression node

- It belongs to both families.
- **Sockets:** N inputs, each with a name and a type, plus an output type. Allowed types are
  `Float`, `Vec3` and `Color`, plus `Sdf` in the implicit family.
  - An `Sdf` input is callable in the script as `name(q)`.
  - An `Sdf` output turns the script's distance into an Sdf. The output carries material 0
    unless a Set Material node assigns one.
- **Changing the socket list:**
  - Rebuilding sockets keeps a link only when `coerce(dryRun)` still passes for it.
  - Then call `api.notifyChange` and `view.syncGraph()`, because the graph snapshot covers
    edges, not socket keys.
  - Socket edits are refused on group instance levels (`structuralEditsRefused`).
  - Orphan flags are cleared in `loadSTRUCT`, as `GroupInputNode` does (group.ts:104-137).

### Expression language (`graph/expr/`)

- **Types:** f32, vec2f, vec3f, vec4f, bool and vecN<bool>.
- **Syntax:**
  - `let` bindings, ending with a final expression
  - arithmetic, unary minus, comparisons (which return bool), and `select(a, b, cond)`
  - vector constructors and swizzles
- **`%` is floored modulo** (`x - y*floor(x/y)`), which is what domain repetition needs.
  WGSL's own `%` truncates, so it isn't used directly.
- **Built-ins** come from a fixed list: sin, cos, tan, abs, min, max, clamp, mix, length,
  dot, cross, normalize, pow, sqrt, exp, log, floor, fract, smoothstep, step, atan2 and
  mod.
- **Built-in variables:** `p` (local point) in the implicit family, and `P`, `Plocal`, `N`
  and `V` in the shader family.
- **Errors** are reported with positions. The node shows its error and emits a finite
  fallback (0, or a large distance), so the rest of the shader still compiles.
- **Emitted WGSL** is typed, and user identifiers are prefixed so they can't collide with
  built-ins.

## Codegen

### Flattening and naming

- The compiler first flattens the graph. It follows GroupNode socket proxies through the
  GroupInput and GroupOutput nodes and applies the boundary socket defaults.
- Every emitted function, `let` and parameter slot is named by a counter the compiler
  assigns, never by node id. Node ids repeat across group levels and across instances.

### Scopes, not one function per socket

- A function per Sdf socket makes compile time grow exponentially when subtrees are shared.
  The pressure test measured 0.26 s at shared depth 10 and 8.5 s at depth 14, because WGSL
  compilers don't merge repeated calls.
- Instead, emit one WGSL function per domain scope, meaning each place where `p` changes
  (transform, repeat, twist, bend).
  - Inside a scope, every node, SDF or scalar, is a memoized `let`. A combine node reads its
    children's `let`s.
  - A domain node starts a child scope and passes it the transformed point.
- **Each SDF node declares a Lipschitz bound.** Scale multiplies the child's distance by its
  minimum axis scale. Twist, bend, displace and the expression node contribute a step
  factor. The march step is `d / L`, and L is computed per scope at compile time from the
  live params.
- **Material id:** the nearer child supplies it when combining. `SdfHit` also carries the
  local point, so procedural materials stay attached to transformed objects.
- **One call site per loop.** The kernels call `sdf()` from a single place per loop: march,
  shadow, AO, and normals evaluated in a 4-iteration loop rather than as 4 inline calls.
- **Size warning:** the editor warns when a compiled graph passes a node-count threshold.

### Parameters

- Numeric props and unlinked socket defaults are read from `params: array<vec4f>`.
- **Each compiled version owns its layout and params buffer.** The pipeline, layout and
  buffer swap together when a compile finishes.
- A generation counter drops results from stale compiles, so a slow compile that finishes
  after a newer one can't replace it.
- **Value edits** only write the current buffer and reset accumulation.
- **Inside a group definition,** a slot with no instance override maps to the definition's
  prop. A value edit there therefore updates live, without waiting for an instance
  reconcile.

### When to recompile

- The compiler hashes the flattened graph and recompiles only when the hash changes. Object
  identity can't be used, because undo and group reconcile replace node objects.
- The hash covers topology, socket keys and types, enum props, expression text and the
  family.
- It leaves out node positions and numeric values.

### Pipelines

- One explicit `GPUPipelineLayout` is shared by every compile. `layout: 'auto'` bind groups
  can't be used with a different pipeline.
- Pipelines are created only with `createComputePipelineAsync`. The synchronous version
  returns at once but stalls the next submit for seconds.
- `getCompilationInfo()` errors (1-based `lineNum`) are mapped back to the node that emitted
  that line, using line ranges the emitter records.

### Materials

- Each material's shader graph compiles to `fn material_<id>(P, Plocal, N, V) -> Surface`,
  and `evalMaterial` switches over material ids.
- All materials live in the single trace kernel for v1, so a shader-graph edit recompiles
  the SDF too. If that latency hurts, a separate material pass is the fallback (Risk 3).

## Renderer

### Device

- Request `maxStorageBufferBindingSize` and `maxBufferSize` up to the adapter's limits.
- Handle `device.lost` by recreating the device, the pipelines and the editor buffers.
- Split dispatches into tiles so no single submit runs long enough to hit the Windows driver
  timeout (TDR).

### Canvases

- Each render editor owns a `<canvas>` in the center container of its dock panels.
- A `ResizeObserver` on that container (`devicePixelContentBoxSize`) does the sizing. Dock
  panel changes don't fire `on_resize`, so the Area hook alone would miss them.
- The canvas format is `getPreferredCanvasFormat()`, usually `bgra8unorm`. The display
  shader does the sRGB encoding, so the output isn't encoded twice.

### Buffers, per editor

- `accum: array<vec4f>`: the radiance sum and the sample count.
- Packed guides, accumulated over samples so silhouettes stay antialiased:
  - albedo as rgba8 in one u32
  - normal octahedral-encoded in 2×16 bits
  - depth as f32
- Two ping-pong buffers for the denoiser.
- Plain buffers are used because read-write storage textures in core WebGPU don't support
  `rgba32float`.

### Passes

1. **Trace.** A compute pass at 8×8 workgroups adds K samples per pixel.
   - Non-finite samples are discarded before accumulating.
   - Sample values are clamped to limit fireflies.
2. **Denoise.** An edge-avoiding à-trous filter (5 iterations) runs once the target sample
   count is reached.
   - It works on radiance divided by albedo and multiplies the albedo back in afterwards.
   - The result is cached until accumulation resets.
3. **Display.** A fullscreen pass applies exposure and tonemapping (AgX or ACES), then sRGB
   encoding.

### Modes

- **Preview:** sphere-traced primary ray, sun with cone-traced soft shadows, SDF-based AO,
  emission and a sky/ambient term.
- **Path trace:** multi-bounce, with a GGX + Lambert uber-BSDF. It has next-event
  estimation to the sun (with angular radius), an analytic sky, emissive surfaces, and
  Russian roulette after bounce 3.

### Scheduling

- A global scheduler shares one frame budget (about 12 ms total) across the render editors
  that haven't converged, and chooses each editor's K. `timestamp-query` is used when the
  adapter offers it.
- Accumulation resets on camera moves, param changes, recompiles and render-setting changes.
- Once every editor has converged, the loop idles.

## Editors and UI

- **UI design.** Load the `frontend-design` skill before building the UI. The theme is a
  path.ux theme file (`themeVars` / `instanceThemeVars`, `setTheme`).
- **Bootstrap:**
  - `window.html` sets `window.haveNwjs = true` before the bundle loads, and includes the
    iconsheet `<img>` elements.
  - `main.ts` installs an icon manager before building the screen. Without one, the first
    area header throws.
- **Default layout:** the render canvas on the left (about 55%), with the implicit graph on
  the upper right and the shader graph on the lower right. Built with the `splitArea`
  recipe from `visualnovel/apps/desktop/renderer/pathux/app/shell.ts:323-366`.
- **Implicit editor.** A `NodeEditor` subclass with its own `areaname`, `tagname` and STRUCT
  name. Its panels are node properties and Add/Library. It calls `super.definePanels` so the
  Group Designer panel stays.
- **Shader editor.** Like the implicit editor, plus a material picker and a Materials panel.
  Its STRUCT saves the shown material id, and it calls `setGraph` again on load.
- **Render editor.** An `Area` with dock panels for render settings, sun/sky, camera, debug
  view and stats.
  - Orbit, pan and zoom go through modal ToolOps, which path.ux requires for drag gestures.
  - The camera is saved in the editor's STRUCT.

## Debugging and testing

- **Unit tests** (Vitest) cover:
  - the expression language
  - flattening and scoping, including two instances of one group
  - the structural hash
  - the params layout
  - golden WGSL output for each node type
  - the embedded-scripts golden file
- **CDP harness**, adapted from `coredcc/apps/testapp`:
  - `nwjs/launcher.mjs` uses port 0 and reads `DevToolsActivePort`. It doesn't pass
    `--remote-allow-origins=*`.
  - `tools/cdp.mjs` provides `eval`, `shot` and `logs`.
  - A smoke script loads each sample file and checks that every pipeline compiles.
- **Debug view modes** encode diagnostics as pixel colors: step count, normals, material id,
  Lipschitz step factor and the guide buffers.
- **GPU tools.** `docs/debugging.md` records RenderDoc and Nsight Graphics capture for NW.js.
  Capture probably needs `--disable-gpu-sandbox`, which is still to be confirmed.

## Phases

Each phase ends with `tsc`, lintrix and the tests passing, plus a CDP screenshot when there
is UI.

1. **Scaffold.**
   - Add the submodule, `package.json`, `pnpm-workspace.yaml`, tsconfig, esbuild, lintrix,
     Vitest, the NW.js launcher, `tools/cdp.mjs` and `docs/setup.md`.
   - Get an empty path.ux screen with three placeholder editors running under NW.js.
   - Probe and record NW's Chromium version, its WebGPU limits, and whether async pipeline
     compiles avoid blocking there too.
2. **Core.**
   - Document, the file format and versioning, `onUnknownClass`, snapshot undo with the
     resolve guards, and the theme.
   - Save, reload and migrate a test file round-trip, plus the scripts golden test.
3. **Graph infrastructure.**
   - Sockets, families, the expression language and node, and the codegen (flatten, scopes,
     Lipschitz, params, hash), with tests.
4. **Implicit nodes and preview renderer.**
   - Primitives: sphere, box, round box, torus, cylinder, capsule, plane.
   - Operators: union, intersect and subtract, with smooth variants.
   - Domain operators: transform, repeat, twist, bend.
   - Others: displace-by-expression, Set Material.
   - Renderer: preview mode, the scheduler, `device.lost` handling and tiled dispatch.
5. **Shader graph and materials.**
   - Nodes: Principled Surface, Emission, Mix Surface, Color, Value, Math, Noise
     (value/gradient 3D), Geometry inputs, Expression.
   - The Materials panel.
6. **Path tracer and denoiser.**
   - Path trace mode, à-trous denoise, and debug views.
7. **Polish.**
   - The path.ux upstream hooks, sample files, docs (architecture and user guide) and
     performance tuning.

## Risks

1. **NW.js's Chromium is untested.** The pressure test ran in Chrome 158. Phase 1 probes NW
   0.112's limits and async-compile behaviour, and upgrades NW if they fall short.
2. **Compile latency on real kernels.** The scope-based codegen fixes the exponential case,
   but a large graph inside the path tracer is unmeasured, as are discrete-GPU backend
   compilers.
3. **Materials share the trace kernel.** A shader-graph edit recompiles the whole kernel
   (see Materials). A separate material pass is the fallback if that's too slow.
4. **Group live params depend on path.ux internals** (definition vs. instance override
   mapping) and could break on a path.ux bump. The phase 3 tests cover it.
5. **Placeholder nodes for removed classes** have not been tried in the graph view yet.

## Pressure test (2026-11-21)

A fresh agent attacked the first draft using the path.ux, nstructjs, lintrix and reference
app sources, plus WebGPU probes run in headless Chrome 158 on an Intel Xe3 GPU.

### Survived

- **WebGPU behaviour:**
  - `getCompilationInfo` reports 1-based line numbers, so errors can be mapped to nodes.
  - `createComputePipelineAsync` doesn't block rendering. During a 2.9 s compile, the worst
    frame took 5.8 ms.
  - Storage buffers are the right choice for accumulation (rgba32float can't be read-write).
  - 8×8 workgroups are within limits.
- **path.ux:** the graph model is headless and testable in Vitest. The delegate can be
  replaced, the add-menu `items` filter exists, and `super.definePanels` keeps the Group
  Designer.
- **Group seams:** they exist, aren't serialized, and are re-wired in `loadSTRUCT`.
- **Dynamic sockets:** they're feasible, and `GroupInputNode` already does it.
- **Files and undo:** FileHelper embeds the scripts and reads files against them. JSON
  reads against the current struct. Graph op undo survives a snapshot reload, because
  `idgen` is saved.
- **Tooling:** the lintrix config, the core esbuild flags and the coredcc launcher design
  all check out.

### Broke, and how the plan changed

**Codegen**

| Problem | Change |
|---|---|
| Node ids repeat across group levels and instances, so names collided. | Names come from a counter the compiler assigns. |
| Shared subtrees made compile time grow exponentially (8.5 s at depth 14). | One function per domain scope with memoized `let`s, and a single `sdf()` call site per loop. |
| Scale, twist, bend and displace break the distance bound. | Each node declares a Lipschitz bound, and the march step is `d / L`. |
| `layout:'auto'` bind groups can't be shared between pipelines. | One explicit pipeline layout. |
| The params layout could change under the old pipeline while a new one compiles. | Each compile owns its buffer, and a generation counter drops stale compiles. |
| Params inside a group definition didn't update until leaving the group. | Slots map to the definition's props when there's no instance override. |
| WGSL `%` truncates, and the expression types had no bool. | Floored-modulo `%`, a `mod` built-in, and bool types. |
| Expression links were kept by socket name only. | Links are re-checked with `coerce(dryRun)`. |

**Renderer and UI**

| Problem | Change |
|---|---|
| Large canvases exceed the default 128 MiB binding limit. | Request the adapter's limits, and pack the guide buffers. |
| `on_resize` misses dock-panel changes. | `ResizeObserver` on the canvas container. |
| `saveUIData` is the wrong place for the camera. | The camera goes in the Area's STRUCT, outside the undo snapshot. |

**Document, files and undo**

| Problem | Change |
|---|---|
| `array(GroupDef)` loses the group refs. | `GroupEntry` carries ref, family and def. |
| `addStructNameMigration` crashes on nested structs. | No renames; struct names are permanent. |
| path.ux's inherited `getVersionSTRUCT` shadows the app's. | Each node class has its own version, and fixups go in `migrateSTRUCT`. |
| A version taken from `package.json` fails silently (strings, prerelease tags, base-64 packing). | A validated constant in `src/core/version.ts`. |
| Pooled `fs` Buffers break `FileHelper.read`. | Copy into a fresh ArrayBuffer first. |
| Snapshot undo left the editors on the old graph and raced the async group resolve. | `refreshGraph`, plus awaiting resolves before undo, redo and input. |

**Tooling**

| Problem | Change |
|---|---|
| The esbuild externals were missing `electron`. | The full external and option list. |
| pnpm 12 ignores `onlyBuiltDependencies`. | `allowBuilds` in `pnpm-workspace.yaml`. |
| lintrix can't find `@typescript/native-preview`. | `typescript@7.0.2`. |
| The barrel has no top-level `Graph`. | Use the `nodegraph` namespace. |

### Gaps the plan missed, now added

- **Codegen:** groups in the codegen, structural hashing, Sdf inputs and outputs on the
  expression node, a local point for materials, NaN guards.
- **Scope decisions:** `time` and opacity are deferred.
- **Renderer:** `device.lost` handling, tiled dispatch, a global frame budget, accumulated
  guides, albedo demodulation and firefly clamping, sRGB encoding for a non-sRGB canvas.
- **Graph UI:** the incomplete family filtering, which needs path.ux hooks; app-owned socket
  classes and their WGSL coercion table; dummy defaultProps.
- **Expression node housekeeping:** `syncGraph` after socket changes, refusing socket edits
  on instance levels, clearing orphan flags.
- **Materials and groups:** seam wiring for runtime-created material graphs, materials
  keyed by id, and the shader editor saving its material.
- **Files:** `onUnknownClass` placeholders and the embedded-scripts golden test.
- **Bootstrap:** `haveNwjs`, iconsheet and icon manager setup.
- **Tooling:** the Vitest plugin, the tsconfig strictness ceiling, lintrix ignores, the
  submodule URL and the path.ux install warning.

### Still unverified

- the NW Chromium version (phase 1 probes it)
- driver timeouts (TDR)
- discrete-GPU compile times
- placeholder nodes in the graph view
- RenderDoc and Nsight capture of NW's GPU process

## Phase 1 results (2026-11-21)

- **NW.js:** NW 0.115.0-sdk (Chromium 152) runs the app. WebGPU works without flags on an
  Intel Xe3 GPU.
- **Buffer limits:** the adapter grants 2 GiB `maxStorageBufferBindingSize` and
  `maxBufferSize`, and the device requests them.
- **Layout and panels:** path.ux's simple.AppState with the custom `makeScreen` produces
  the planned three-area layout, and the dock panels render in all three editors.
- **Async compiles:** they don't block the page in NW either. CDP evals kept answering
  while a large `createComputePipelineAsync` was in flight.
- **Compile blowup:** a 13-level shared-subtree chain (each level calling the previous one
  twice, with different arguments) was still compiling after more than 5 minutes in NW's
  Chromium. That is far worse than the pressure test's Chrome 158 numbers, which strongly
  confirms the scope-based codegen. Phase 3 should also add a test that rejects
  graphs whose emitted call tree is exponential.
- **Tooling:** `tsc` 7.0.2 typechecks the path.ux sources cleanly. lintrix (WASM engine)
  catches rule violations. Vitest imports the headless graph model.

## Phase 2 results (2026-11-21)

- **Document model:** `src/core/document/` holds `Document`, `Material`, `GroupStore` /
  `GroupEntry` and `RenderSettings`. All are registered as `implicit.*` structs and exposed
  through the data API with tooltips.
- **Group store:**
  - The three seams are wired in `Document.loadSTRUCT`, in `Document.create` and in
    `addMaterial`.
  - Loaders are scoped by family, and refs are namespaced by family
    (`shader_group_1`, …).
- **File format:**
  - `FileHelper.write` writes files.
  - Reading uses our own loop over the same layout, because `FileHelper.read` hides the
    `onUnknownClass` hook (see `docs/debugging.md`). A removed class now loads as an
    `UnknownStruct` placeholder with its data intact.
- **Phase 3 follow-up:** inside `graph.nodes`, that placeholder is not a graph Node yet.
  Phase 3 needs a Node-shaped placeholder so the editor can show it.
- **Tests:**
  - round trips: file, file read from inside a larger buffer, undo snapshot
  - version validation
  - removed-class loading
  - golden embedded schema in `tests/golden/schema.txt`. It covers the headless struct
    set; the app also registers UI structs that the test doesn't import.
- **Undo:**
  - `DocumentToolOp` snapshots the Document. `AppState.undo` and `redo` await
    `settle()` first, and `replaceDocument` resolves groups before notifying listeners.
  - Verified in the app over CDP: add/undo/redo of materials, data API writes, and a
    save → load round trip that includes the screen.
- **Theme:**
  - `src/theme/theme.ts`, designed with the frontend-design skill: neutral graphite
    surfaces, an amber accent and an ice-blue focus colour, using Segoe UI Variable.
  - `src/theme/icons.ts` makes a dark-theme copy of path.ux's icon sheet.
- **path.ux fixes,** merged upstream; the submodule is at path.ux master `fb52e448`. The
  Replace… and Group Designer hooks from this plan are still to do, in a later PR.
  - joeedh/path.ux#16: VectorPanel dropped its first datapath delivery. It now has a
    regression test in path.ux.
  - joeedh/path.ux#17: Check hard-coded a `poppins` label font, and the dropbox glyph
    colour is now themeable (`dropbox.GlyphColor`).
