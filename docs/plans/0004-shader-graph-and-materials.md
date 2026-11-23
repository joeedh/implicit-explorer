# Plan 0004: Shader graph and materials

Status: revised after the pressure test (see the last section).

Phase 5 of plan 0001. It builds on plans 0002 (codegen) and 0003 (preview renderer).

## Goal

- The shader node set from plan 0001. Phases 3 and 4 already made Value, Math, Geometry,
  Expression, Combine/Separate XYZ and Material Output.
  - New: Emission, Mix Surface, Color, Noise.
  - Finished: Principled Surface, which phase 3 left as a placeholder.
- Materials a user can manage: a Materials panel and a header picker in the shader editor.
- Materials a user can assign by name, instead of typing an id into Set Material.

Out of scope:
- light cast by emissive surfaces, and any path tracing (phase 6). Emission is only visible
  directly, as today.
- transparency, transmission, coat, sheen, subsurface, bump and normal mapping
- Color Ramp and Mix Color. An Expression does both: `mix(a, b, t)`.
- noise in the implicit graph. Noise starts shader-only; widening its family later doesn't
  break saved files.
- sharing materials between files

## Measurements taken while planning (2026-11-22, NW 0.115, Intel Xe3 iGPU)

The probe built the real trace kernel with a 30-sphere scene and N materials. A nonce
defeated shader caching. "Noise" is one 8-octave-max fBm per material, and "heavy" is four.

| materials | no noise | noise, unrolled | noise, looped | heavy, unrolled | heavy, looped |
|---|---|---|---|---|---|
| 1 | 268 ms | 357 ms | 334 ms | 596 ms | 356 ms |
| 5 | 305 ms | 627 ms | 385 ms | 1.9 s | 708 ms |
| 20 | 340 ms | 1.95 s | 725 ms | 8.0 s | 2.5 s |

(medians of three; "no noise" comes from a separate run of the same probe)

- Plain materials are nearly free: 20 of them add about 70 ms.
- Noise costs about 85 ms of compile per call when the eight corners are written out, and
  about 28 ms when a loop visits them. Backends inline every call. **Noise loops over its
  corners.**
- A separate material pass (plan 0001, risk 3) isn't worth building for this.
- Builds are asynchronous, so this is the delay before an edit shows, not a UI freeze.
- Not measured: the run-time cost of noise. A sample evaluates its material once and the
  distance field up to 361 times, so it should be small. Phase 5 checks it.

## The surface

- `Surface` gains `specular: f32`, the reflectance of a dielectric at normal incidence:
  F0 = 0.08 · specular, so 0.5 is the 0.04 the preview kernel hard-codes today. Without it,
  Emission could not be a pure emitter: a black dielectric still reflects 4%.
  It's clamped to 0..1.
- The preview kernel uses it in place of the constant, and scales the grazing reflectance
  with it: `f90 = clamp(50 · max(f0), 0, 1)`, `F = f0 + (f90 − f0) · (1 − h·v)^5`. Schlick's
  formula goes to 1 at grazing angles even with F0 = 0, which left a backlit emitter over
  90% of its reflection. At specular 0.5 this is identical to today.
- `surface_mix(a, b, t)` in the prelude lerps every field.

## Nodes

All are shader-family, and every node, socket and prop has a tooltip.

| Node | Inputs | Output | Code |
|---|---|---|---|
| Principled (`ShdPrincipled`) | base color, roughness, metallic, **specular** 0.5, emission, **emission strength** 1 | surface | clamps as today; emission · max(strength, 0) |
| Emission (`ShdEmission`) | color (white), strength 1 | surface | black base, roughness 1, specular 0 |
| Mix Surface (`ShdMixSurface`) | A, B, factor 0.5 | surface | `surface_mix`, factor clamped to 0..1 |
| Color (`ShdColor`) | — | color | a color prop, as a live param |
| Noise (`TexNoise`) | vector, scale 5, detail 2, roughness 0.5, lacunarity 2 | value | see below; `kind` prop: Gradient or Value |

- **Output sockets are read-only.** path.ux lists an output's default as an editable row that
  does nothing. The app's socket constructors set `READ_ONLY` on an output's default.

- **Old files.** `ShdPrincipled` gains two inputs. path.ux's `_loadSockets` creates sockets
  a file lacks at their defaults, and the defaults reproduce today's look. A test loads a
  Principled saved without them.
- **Mix is a lerp of parameters,** not a stochastic choice between two lobes. It's exact at
  0 and 1 and cheap. Its tooltip says so.
- **Code moves** from `nodes/shader.ts` into `nodes/shader/` (`base`, `surface`, `input`,
  `texture`, `output`), as the implicit nodes did. Type names don't change.

### Noise

- fBm of 3D lattice noise, the sum over `detail` octaves, scaled by its total amplitude to
  0..1 and clamped. Any input can be link-driven, so the code clamps them all: detail to 1..8,
  roughness to 0..1, lacunarity to 1..8, and the coordinates to ±1e9 per octave. Without that,
  roughness −1 divides by zero and huge scales give infinity minus infinity.
- Each octave has a constant offset, the first included. Otherwise every octave's lattice
  lines up at the origin and on the y = 0 plane, where the default Plane sits.
- Gradient noise has a gain, calibrated on the GPU, because plain gradient fBm spans only
  about 0.24 to 0.75.
- Gradient noise uses the corner's hash as a gradient. Value noise uses it as a value. The
  kind is a codegen constant; everything else is a live param, including `detail`.
- The hash is an integer `pcg3d` on `vec3i(floor(p))`. No sin-based hash.
- **Coordinates.** An unlinked vector input means the local position, `si.Plocal`, so a
  texture sticks to its shape. That holds when Set Material is inside the Transform; with
  Set Material outside, the local position is the outer space's. The tooltip says so.
  - The socket's default is `READ_ONLY`, which hides its sliders. `useDefaultValue = false`
    doesn't work: path.ux neither copies nor saves it.
  - `ctx.linked()` doesn't count a source that is a group boundary's default (`dir === "in"`)
    when the consumer's own default isn't editable. Otherwise noise inside a group with an
    unlinked vector reads a constant (0, 0, 0).
- The helpers go into the module only when a node asks for them, through a new
  `ctx.helper(name, code)`. A document without noise compiles to the same code it would
  without this feature.

## Codegen changes

- `EmitContext.helper(name, wgsl)`: adds a chunk once, after the prelude.
- `EmitContext.cost(n)`: adds to the scope's emissions, so `expandedSize` reflects compile
  time. Plan 0003's probe gives about 1.7 ms per implicit node, so a noise counts as 16.
- `EmitContext.materialIds`: lets Set Material warn when its material doesn't exist. The id
  is a live param, but the compile runs on every change, so the warning stays current.
- **Size limit.** Today a scene over `SIZE_LIMIT` drops the shape but still emits every
  material, and the message blames the shape. The two are now measured separately, each
  against `SIZE_WARN` and `SIZE_LIMIT`:
  - `expandedSize` and `refused` keep meaning the shape, as the Render panel labels them.
    `materialSize` is new.
  - Materials over the limit: the largest becomes `surface_default()`, repeatedly, until the
    rest fit. Its Material Output gets a message. So does the graph as a whole, naming the
    material, because messages about a graph that isn't on screen aren't shown.

## Material management

- **Undo across snapshots (existing bug, fixed first, in its own commit).** path.ux runs undo
  with a `LockedContext` that holds `document` by reference. A `DocumentToolOp` undo replaces
  the Document, so every older op then undoes against the discarded one. `AppContext` gets
  `document_save`/`document_load` (and the same for `renderSettings`) so a locked context
  always reads the live Document.
- **Ops** (snapshot undo, via `DocumentToolOp`):
  - `material.add`: exists; gains unique names ("Material 2")
  - `material.duplicate`: copies the graph through nstructjs, wires the group store and awaits
    `resolveGroups()`, and only then adds the material. path.ux doesn't roll back an op that
    throws halfway.
  - `material.remove`: exists; gains a `canRun` that refuses to remove the last material
  - Ops that default to the active material resolve its id once and keep it. The active
    material isn't part of undo, so a redo could otherwise act on a different one.
- **Rename** goes through `document.materials[<id>].name`, which records undo. Not
  `document.activeMaterial.name`: its path would resolve to whichever material is active when
  undo runs. The header's name field is replaced by the picker.
- **Materials panel**, in the shader editor's left dock below the Node panel: a list box, then
  New, Duplicate, Remove buttons and a name field.
  - The list box is in manual mode, refilled when a key of ids, names and the active id
    changes. In data-bound mode each refill deselects first and would write that back.
  - Selecting a material isn't an undo step. A snapshot undo restores the material that was
    active when the op ran.
- **Header picker:** a menu listing the materials, for when the panel is closed.
- **Set Material:** in the Node panel, the id becomes a dropdown of material names. It writes
  the same `material` prop through its datapath with undo, so old files are unaffected.
  - The enum is keyed by id (`m7`) with explicit labels. path.ux rewrites enum keys into
    display names, and a material called "constructor" would break the panel.
  - The panel's rebuild key includes the material ids, names and the current value, so the
    labels stay current. Duplicate names get their id appended. A missing id shows as
    "Missing (7)".
  - The node frame on the canvas still shows the number.
- **Deleted materials.** A Set Material pointing at one falls back to the first material,
  as the kernel does today, and now carries a warning badge.

## Testing

- **Vitest:** goldens for each new node, the old-file Principled, the size refusals (built with
  `cost()`, see the recursion limit below), helper dedup, the missing-material warning, unique
  names, duplicate with a group inside, noise in a group with an unlinked vector, and undo of
  graph edits, renames and material ops in one sequence.
- **GPU:** `tools/noise_check.mjs` evaluates both kinds on the GPU and checks:
  - the value before its final clamp is finite and mostly within 0..1, with mean near 0.5
  - continuity across lattice planes, including negative coordinates
  - coordinates up to 1e30, infinite scale, and out-of-range roughness and lacunarity
- `tools/validate_wgsl.mjs` on the new goldens.
- **In the app:**
  - build and edit each node; confirm param edits don't recompile
  - add, duplicate, rename, remove and undo materials, with two shader editors open
  - assign by name; delete an assigned material and see the badge
  - the compile times above, on real graphs, and the run-time cost of a noise material

## Risks

1. **Compile latency with many noise calls.** The size warning now sees it. If it bites,
   the fallback is a 3D noise texture, which needs a binding but compiles to one lookup.
2. **`surface_mix` is not physically exact** for metal and dielectric mixes. Acceptable for
   a preview; phase 6 may make it stochastic without changing the graph.
3. **Every golden changes once,** the Lipschitz scenes included, because `Surface` grows a
   field. `schema.txt` gains the new node classes.
4. **Deep graphs overflow the compiler's stack (existing).** A linear chain of about 1400 to
   2300 nodes hits JavaScript's recursion limit before `SIZE_LIMIT`. Not addressed here.
5. **`surface_mix` with an infinite emission** gives NaN at a factor of 0 or 1. The kernel
   drops the sample.

## Pressure test (2026-11-22)

A fresh agent tried to falsify the first draft, with headless tests and small GPU modules.

### Survived

- Sockets missing from a saved Principled return with working defaults, in root graphs, group
  definitions and instances.
- Specular 0.5 is bit-identical to the hard-coded 0.04.
- An id written to Set Material through its datapath undoes and redoes (given the undo fix),
  and per-instance overrides read correctly.
- Async op `exec`, and redo of it. Duplicating a graph with groups through nstructjs.
- f32 to i32 conversion saturates, on this GPU.
- Color keeps its color type through copies. A new panel appears in old saved layouts.
- A cost of 16 per noise call.

### Broke, and changed the plan

- **Undo after a snapshot undo** applied to the discarded Document. Tested: after add-node,
  rename, set-id and add-material, four undos reverted only the last.
- **Rename via `activeMaterial`** undid into the wrong material.
- **The data-bound list box** reset the active material on every refill.
- **`useDefaultValue = false`** was lost on copy and load.
- **Unlinked noise in a group** read a constant.
- **Specular 0** left the grazing reflection.
- **fBm normalization** broke on roughness −1, huge scale and lacunarity. The zeros that came
  back were a clamped NaN, so a range check would have passed.
- **Size messages** for a material that isn't on screen would never have been shown.
- **Dropdown labels** were rewritten by path.ux and went stale.

### Gaps it found, now in the plan

- Redo of "remove the active material" could remove a different one.
- An op that throws halfway isn't rolled back.
- Dropping all materials over the limit would grey out unrelated ones.
- Read-only output sockets, noise contrast, octave alignment and the local-space tooltip.

### Not verified by it

- The compile-time table and the run-time cost of noise. Behavior on other GPUs. The UI in
  the app.

## Results (2026-11-22)

All of the plan is built, in the branch `phase5-shading`.

- **Tests:** `tests/materials.test.ts` covers the nodes, the size limits, material copies and
  loading older Principled nodes. `tests/undo.test.ts` covers redo onto the first run's
  material and renaming by id. One bug found by them: `setFlag`'s second argument combines
  flags and isn't an on/off switch, so every input became read-only at first.
- **Noise:** `tools/noise_check.mjs` passes on the GPU for both kinds.
  - The contrast of gradient noise is 1.6, with 0.03% of samples outside 0..1 before the clamp.
  - Broken variants (a changed corner hash, a shifted fraction, linear weights, no gain or
    position clamp) all fail it. Removing the lacunarity clamp doesn't, because the position
    clamp covers it.
  - The continuity threshold had to come down to 5 units per unit of distance. At 20, a
    shifted fraction passed.
- **Compile time:** the two-noise golden takes 83 ms and the similar small modules 10 to 28,
  so very roughly 30 ms per call, near the estimate of 28. One run, not repeated.
- **Run time:** three noise spheres cost 15 to 31 ms per megapixel at any detail from 1 to 8,
  against 16 to 24 without noise. Any difference is below the scatter of the measurement.
- **In the app:** the Materials panel (add, duplicate, remove, select, rename, undo and redo),
  the header picker, the Set Material dropdown, the missing-material warning and Ctrl+Z all
  work with real mouse and keyboard input.
  - Two shader editors open at once stay in sync.
  - Value edits, and Set Material's id, don't rebuild the pipeline. The noise kind does.
  - Materials named `constructor` and `a_b & <c>` show and pick correctly.
- **Not checked in the app:** the size limits (only by unit tests), and the compile time of a
  large graph with many noise calls.
- **Seen here, fixed after:** ambient occlusion went solid black where a sphere touches a plane.
  The occlusion code is phase 4's. See `docs/debugging.md`.
