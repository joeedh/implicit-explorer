# Plan 0003: Implicit node set and preview renderer

Status: revised after the pressure test (see the last section).

Phase 4 of plan 0001. It builds on plan 0002, whose results section lists what phase 3
left for this phase.

## Goal

- The full implicit node set from plan 0001: primitives, CSG operators with smooth
  variants, domain operators (transform, repeat, twist, bend), displace and Set Material.
- A real-time preview in the render editor:
  - an orbit camera
  - progressive accumulation up to a sample count
  - the sun with soft shadows, AO, a sky term and emission, shaded with the materials'
    `Surface`
- Scheduling that keeps the UI responsive and the GPU under the Windows driver timeout.
- Recovery from `device.lost`.
- Codegen and GPU compile messages shown on the node frames that caused them.

Out of scope, and the phase that has it:
- the path tracer, the denoiser and the guide buffers (phase 6). Path Trace mode
  renders the preview until then, with a note in the Render panel.
- shader nodes beyond phase 3's set, and the Materials panel (phase 5)
- debug views other than Steps and Normals (phase 6)

## Measurements taken while planning (2026-11-22, NW 0.115, Intel Xe3 iGPU)

- **Codegen cost.** `compileScene` takes 0.05 ms for the default scene. It takes 1.2 ms at
  450 nodes and 3.4 ms at 1800 nodes. `writeParams` takes 0.26 ms at 450 nodes and
  0.8 ms at 1800.
  - Running both on every frame unconditionally is too much at large sizes. So both
    run only while there is activity (see Change detection).
- **`sdf()` call sites.** The probe compared a preview-like kernel with four call sites
  (march, normals, shadow and AO loops) to one loop with one call site that switches
  between those phases. Shader caching was defeated with a per-module numeric nonce.

  | expanded size | four call sites | one call site |
  |---|---|---|
  | 92 | 500 ms | 140 ms |
  | 452 | 3.6 s | 0.76 s |

  - Run time at 256×256 was the same for both: 8.0 against 8.4 ms at size 92.
  - Backends inline every call site, so compile time scales with the number of call
    sites. **The kernel has one `sdf()` call site.**
- **Per-pixel cost.** At size 92, one sample over 256×256 took 8 ms. At 1080p, one
  sample per pixel would be about 260 ms. Full-frame dispatches are therefore out:
  the work is tiled and budgeted.
- **TDR is real here.** A probe that put ten 146 ms dispatches into one submit (about
  1.4 s) lost the GPU process. After that every `requestAdapter` returned null until the
  app restarted, and a later run took the whole NW process down. The scheduler caps
  every submit's predicted cost (see Scheduling).

## Node set

Every primitive is centered on the origin; Transform moves it. Each node gets a
`description` and every socket and prop a tooltip, per CLAUDE.md. The nodes move from
`src/graph/nodes/implicit.ts` into `src/graph/nodes/implicit/` (`primitives.ts`,
`combine.ts`, `domain.ts`, `misc.ts`). Type names stay the same, so saved files still
load.

### Primitives

| Node | Inputs | Distance |
|---|---|---|
| Sphere | radius | exact (exists) |
| Box | half size, rounding | exact (exists); rounding gives the round box |
| Torus | major radius, minor radius (in the XZ plane) | exact |
| Cylinder | radius, half height, rounding (Y axis) | exact (iq's rounded cylinder) |
| Capsule | half height, radius (Y axis) | exact |
| Plane | normal (vec3), offset | `dot(p, n̂) - offset`, n̂ normalized, Y when zero |

- Radii and sizes are clamped to ≥ 0 in WGSL. The minor radius is clamped to
  ≤ the major radius.

### Combine

| Node | Distance | Material and local point |
|---|---|---|
| Union (exists) | `min(a, b)` | from the nearer |
| Intersect | `max(a, b)` | from the operand whose surface is the boundary (the larger) |
| Subtract (A − B) | `max(a, -b)` | A's, unless B's surface is the boundary (the cut face), which takes B's |
| Smooth Union (exists) | polynomial smooth min | switches at the blend midpoint |
| Smooth Intersect | `-smin(-a, -b, k)` | switches at the blend midpoint |
| Smooth Subtract | `-smin(-a, b, k)` | switches at the blend midpoint |

- Cut faces take the cutter's material, as Blender's boolean does. Set Material on B
  colors the cut.
- Helpers `sdf_max`, `sdf_sub`, `sdf_smax` and `sdf_ssub` join `sdf_min` / `sdf_smin`
  in the prelude.

### Domain operators

All of them evaluate their child through `ctx.sdfAt`, which makes a child scope (plan
0002, Scopes).

- **Transform** (exists).
- **Repeat.** Inputs: shape, spacing (vec3), count (vec3). Prop: Check neighbors (bool,
  default on).
  - Per axis with spacing s > 0: `q = p - s * clamp(round(p / s), -n, n)`. A count of 0
    means unlimited on that axis.
  - An axis with spacing ≤ 0 is not repeated.
  - **Plain cell folding is not a lower bound,** even when the shape fits in its cell.
    An off-center shape's neighbor copy can be nearer than the copy in the point's own
    cell. That is the common pattern Repeat(Transform → shape).
  - **With Check neighbors on,** each repeated axis also evaluates the nearest neighbor
    cell, and the result is the nearest hit: 2ⁿ calls for n repeated axes. This is exact
    when the shape fits inside its cell. The expanded size grows by the same factor,
    which the size warning reports.
  - **With it off,** one call is made. The tooltip says the result is only right for
    shapes symmetric about the cell's center.
  - The spacing and the count are packed per axis as `(s, 1/s, n, enabled)`. A disabled
    axis packs 1/s as 0, not infinity, so no NaN reaches the shader.
- **Twist.** About the Y axis, k in degrees per unit (packed as radians).
  - `q = (R(k·y) · p.xz, p.y)`.
  - The bound is plan 0002's: `u = |k| (r + |dc|) / 2`, `L = u + sqrt(1 + u²)`, with
    `r = length(p.xz)`.
- **Bend.** Bends the X axis toward +Y, k in degrees per unit.
  - `q.xy = R(k·x) · p.xy`.
  - Its Jacobian is `R · [[1 − k·y, 0], [k·x, 1]]`. That is not a pure shear, so the twist
    bound is too small (by up to 1.25×).
  - The bound is `L = 1 + |k| (r + |dc|)`, with `r = length(p.xy)`, because
    σ ≤ 1 + |k|·r.
- **Why the bounds hold for a whole step.** Suppose the nearest surface point is at
  distance D < d′ = |dc| / L. Every point on the segment to it has r ≤ r_p + D, so
  |dc| ≤ L(r_p + D) · D < L(r_p + |dc|) · d′ = |dc|, a contradiction. This needs only the
  child to be a lower bound. It holds however the root combines the result, including
  under Intersect, where the march's step can be larger than |dc|.

### Others

- **Displace.** Inputs: shape, amount (float), steepness (float, a prop).
  - `d' = (d + amount) / (1 + steepness)`.
  - Steepness is the most `amount` changes per unit of distance. The tooltip suggests
    the expression's own `lipschitz` value.
  - The amount comes from any float source, usually an Expression reading Position.
- **Set Material** and **Position** (exist), and **Expression** (exists).

### Safety factor

- The march steps by `0.9 · d`. The smooth operators don't need it: the polynomial smooth
  min's gradient is `h∇a + (1 − h)∇b`, so it is exactly 1-Lipschitz.
- The margin is for user-set bounds, which can be optimistic: an expression's
  `lipschitz` and Displace's steepness.

### Distance validation

A node's output must stay 1-Lipschitz after its correction, with 0 on the surface. That
makes it a lower bound on the true distance, which is what sphere tracing needs.
`tools/lipschitz_check.mjs` tests this on the GPU (see Testing). A node that fails gets
its bound fixed, or a documented safety factor.

## Renderer

### Modules

- `src/render/gpu/device.ts`: the shared device, plus `onGpuLost` / `onGpuReady`
  listeners and the retry limit.
- `src/render/camera.ts`: `OrbitCamera` (`implicit.OrbitCamera`): target, yaw, pitch,
  distance and fov, with basis, orbit, pan and dolly math. It is headless, so tests
  import it.
- `src/render/scene.ts`: `SceneManager`, a singleton. It compiles, builds pipelines, owns
  the params buffer and holds the messages.
- `src/render/kernels/`: WGSL as TS strings.
  - `bindings.ts`: the shared bind group layouts and their WGSL declarations
  - `preview.ts`: the trace kernel
  - `display.ts`: the display pass
  - `common.ts`: RNG and tonemaps
- `src/render/view.ts`: `RenderView`, one per render editor. It owns the canvas context,
  the accumulation buffer, the per-view uniforms and the accumulation state.
- `src/render/scheduler.ts`: the frame loop and activity gate.
  `src/render/schedule_model.ts` holds the pure cost model and budget split, so it can
  be tested headlessly.
- `src/core/ops/view_ops.ts`: modal camera ToolOps.

### Bindings

The pipeline layout is created once per device and shared by every pipeline.

- **group 0:** `params: array<vec4f>` (read-only storage). It belongs to a compile and
  swaps with its pipeline.
- **group 1**, per view:
  - `frame: FrameUniforms`: camera basis and origin, the pixel cone angle, the sun, the
    sky, AO strength, the sample seed, and the accumulation region's base, width and
    height
  - `accum: array<vec4f>` (read-write): the radiance sum and the sample count
  - `tiles: array<vec4u>` (read-only): each tile's origin and round for this dispatch
  - `stats: array<atomic<u32>>` (read-write): march iterations, for the cost model
- The display pass has its own small layout: `accum` (read-only in the fragment stage)
  and a display uniform with exposure, tonemap, the debug view and the region sizes.

### The trace kernel (one `sdf()` call site)

- `@workgroup_size(8, 8)`. A dispatch covers `tiles.length` tiles of 64×64 pixels:
  `dispatchWorkgroups(8, 8, nTiles)`, where `global_invocation_id.z` picks the tile.
  Pixels outside the region return early.
- **One loop, one call site.** Each iteration evaluates `sdf_root(q)` once, then advances
  a phase:
  1. **March.** It steps by `0.9 · d`, up to 256 steps.
     - It hits when `d < max(1e-4, 0.5 · coneAngle · t)`.
     - It stops at `t > 200` (`farDistance`, a constant for now).
     - **Out of steps** with `t < far`, it counts as a hit when `d < 0.02 · t`, and as a
       miss otherwise. This keeps grazing silhouettes and the horizon of a Plane from
       speckling with sky.
     - The hit latches `mat` and `plocal`. The later phases only need `d`.
  2. **Normal.** Four tetrahedral taps, `ε = max(1e-4, coneAngle · t)`.
  3. **Shadow.** iq's improved soft shadow toward the sun, with `k = 1 / tan(sunAngle)`
     and at most 96 steps.
  4. **AO.** Five taps along the normal.
- Then, outside the loop:
  - `eval_material(mat, ShadeInput(P, plocal, N, V))`, the second and last scene call
    site
  - shading: Lambert plus GGX specular for the sun, sky ambient × AO × albedo, plus
    emission
  - a miss shows the sky gradient and the sun disk
- **Samples.** Each sample jitters the ray within its pixel (box filter) with a PCG hash
  of the pixel, the tile's round and the reset seed.
  - The round is the number of samples the tile has been dispatched, tracked on the CPU
    and passed per tile (`tiles: array<vec4u>`: origin, round). Convergence counts
    rounds, not `accum.w`.
  - Otherwise a dropped sample would reuse the same jitter forever, the pixel would
    never reach its count, and the loop would never idle.
  - A non-finite result is dropped. Each channel is clamped to 64.
  - The kernel adds its march iterations to a small stats buffer with `atomicAdd`. The
    scheduler uses it for the worst-case prediction (see Scheduling).
- **CPU guards on the inputs:**
  - `sunAngle` is at least 0.05°, so `k = 1 / tan(sunAngle)` stays finite.
  - A zero `sunDirection` falls back to the default direction.
- **Debug views,** chosen by a uniform: Steps (march iterations as a heat ramp) and
  Normals. They write the same accumulation, so they antialias too.

### Accumulation

- One `accum` buffer per view, with two regions:
  - **full,** at canvas resolution
  - **low,** at canvas / s, where s ∈ {2, 3, 4, 6, 8}
- **On any reset** (a camera move, a param change, a new pipeline, a render setting or a
  resize), both regions are cleared.
- **Choosing s.** The view picks its scale s from the cost model: the smallest s whose
  whole low region fits the frame budget. With s = 1, it goes straight to the full stage.
  - **Hysteresis:** s is kept across resets during a continuous interaction. It is
    re-picked only when the predicted low-region cost is above 1.5× or below 0.33× the
    budget. That stops it flickering between two values while orbiting.
- **Both stages are tiled.** Tiles get one sample each in round-robin order, as many per
  frame as the budget allows, so a low region too slow for one frame still progresses.
- **Low stage.** It runs during interaction and accumulates for as long as nothing
  changes.
- **Full stage.** It starts once nothing has changed for 150 ms.
  - A tile is done when its round reaches `previewSamples`. When every tile is done, the
    view has converged.
- **Display.** For each canvas pixel, the pass uses `full.rgb / full.w` when `full.w > 0`.
  Otherwise it uses a bilinear sample of the low region, or the editor's background
  color when that is empty too. The trace kernel draws the sky for misses; the display
  doesn't need the camera. It then applies exposure, tonemaps (AgX, ACES or clamp) and encodes sRGB.
  - The display pass runs only when the accumulation changed or the display settings did.
- **Known artifact.** During the first full round, finished tiles sit next to low-res
  ones. This is accepted; it only shows when a scene is too slow for a full frame.

### Scheduling

- **One `requestAnimationFrame` loop** for all views. It stops when every view has
  converged, there is no activity and no work is in flight.
  - It restarts on activity, a kick, or a canvas resize.
- **Cost model.** Each view keeps an exponential moving average of the cost of one
  sample per pixel, in ms per megapixel. It is per pipeline: a new pipeline restarts it.
- **Cold start.** After a new pipeline, the view starts at s = 8 with one tile, then
  measures. The first measurement after a pipeline swap is discarded: it was 40 ms of
  wall time for 0.07 ms of GPU work.
- **Budget.** `min(12 ms, 0.6 × the measured rAF interval)` of GPU time per frame, shared
  equally by the views that have work.
  - Each view gets as many tiles as its share covers, at least one, in one dispatch.
  - Growth is capped at ×1.5 per frame. A tile count only grows after a measurement
    confirms the last one.
- **TDR insurance applies to the whole submit,** which is what the 1.4 s incident was.
  Two predictions are capped:
  - the average one (ms per megapixel-sample) at the budget
  - a worst case, pixels × the loop's maximum iterations × measured ms per iteration
    (from the stats buffer), at 500 ms per submit
  - The worst case matters because a param edit can raise the cost about 30× with no
    recompile: Repeat going unlimited, a high steepness, or zooming onto a surface.
    Tile costs also vary about 10×.
- **Measuring.**
  - With `timestamp-query` (this adapter has it): a query pair around each view's pass,
    resolved and read back asynchronously. The timestamps are quantized to about 65 µs.
  - Without it: the time from submit to `onSubmittedWorkDone`, minus an idle floor
    measured with an empty submit. The raw latency is 3 to 5 ms even for 0.1 ms of work.
- **In flight.** At most two frames of trace work are in flight. With one, the ~3 ms
  completion latency would skip every other frame at 60 Hz. Beyond that, the loop only
  runs the display.
- **One submit per frame,** with every view's trace and display passes. Each view has
  its own uniform, tiles and stats buffers, so a single `writeBuffer` per buffer per frame
  is enough.

### Change detection

The activity gate decides when the change checks run.

- **Activity** is any pointer, wheel or key event on the window, listened for with
  `capture: true`. path.ux modals (slider, node and link drags) stop propagation in
  their own capture listeners, so a bubbling listener would miss every drag. The
  renderer is active until 500 ms after the last event.
- **Kicks** make it active immediately:
  - a document replace
  - `graphChanged`
  - undo and redo
  - camera ops
  - render setting edits
  - a finished pipeline build, and a device loss or recovery. Without these, an idle
    loop would never show the new pipeline, or never come back after a loss.
  - `_debug.kickRender()`, for CDP tests, which don't produce input events
- **While active, on every frame:**
  - `writeParams` runs into a scratch array, which is compared bitwise with the last
    upload (as u32s, so a NaN doesn't count as a change every frame). A difference
    uploads the params and resets every view.
  - Each view's FrameUniforms are diffed the same way, which catches render setting
    edits and camera changes.
  - `compileScene` runs every 100 ms, and right away after a kick.
    - **Equal hash:** the new slots and `lineNodes` are adopted anyway. New Node objects
      with identical code come from File → New, reloading a file, and every undo, and the
      old slots would read dead nodes.
    - **New hash:** a pipeline build starts.
- **The change check runs with no render editor open too,** so codegen badges stay
  current. Only pipeline builds need a view.
- **Pipeline builds.**
  - A generation counter drops stale builds.
  - The old pipeline keeps rendering until the new one is ready. The render editor
    header shows "Compiling…".
  - The new pipeline, its params buffer and the scene swap in together, and every view
    resets.
  - A failed build keeps the last good pipeline. The editor shows "Shader error:
    showing the last version that compiled".
- **Refused scenes** (over `SIZE_LIMIT`) compile to the empty shape, as phase 3 does.
  The error shows on the Output node.
- **The params buffer** always has at least one vec4f. A zero-size binding fails
  validation, which happens when there is no Output node.

### Device loss

- **`getGpu()`** clears its cached promise when initialization fails, so a retry
  really retries. After a GPU-process crash, `requestAdapter` returns null until the app
  restarts. That counts toward the retry limit, and the message says to restart.
- **On loss,** listeners drop every GPU object: the pipelines, the buffers, the bind
  groups and the canvas configuration.
- **The next frame** calls `getGpu()`, which makes a new device. Then:
  - views reconfigure their canvases and recreate their buffers
  - `SceneManager` rebuilds the pipeline for the current scene, ignoring the hash
- **Retry limit.** After three losses within 30 s, the loop stops. The GPU panel shows
  the reason and a Retry button.
- **Testing:** `device.destroy()` over CDP behaves like a loss (reason `destroyed`), so
  the smoke test uses it through `_debug.gpuDevice()`.
- **View lifecycle.** A view registers with the scheduler on `init` and unregisters,
  destroying its buffers, on `remove` and `on_area_inactive`. Replacing the screen on
  file load removes the old editors, so their views go away too.

### Camera and navigation

- **`OrbitCamera`** is saved in the RenderEditor STRUCT, a new field that old files load
  with defaults. The fov is vertical, 40° by default.
- **Gestures:**
  - middle-drag orbits, Shift+middle-drag pans, Ctrl+middle-drag dollies
  - the wheel dollies
  - Alt+left-drag orbits, for touchpads
- **Ops.** The drags are modal ToolOps (`view3d.orbit`, `view3d.pan`, `view3d.dolly`)
  with `UndoFlags.NO_UNDO`. The editor builds the op with a reference to itself.
  - Escape or a right-click cancels. The op restores the camera in its own
    `modalEnd(true)`, because the toolstack skips its cancel handling for NO_UNDO ops.
  - A right-click during a middle drag is a chorded press. It arrives as a `pointermove`
    with `buttons & 2`, not as a `pointerdown`.
  - A middle `pointerdown` on the canvas calls `preventDefault()`, so Chromium doesn't
    start autoscroll.
- **"Reset view"** in the header restores the default camera. SDFs have no cheap bounds,
  so there is no "frame all".
- Every camera change resets only that view.

### Settings

- **`RenderSettings.previewSamples`** (int, default 32), a new field. Path Trace keeps
  `targetSamples`.
- **`RenderSettings.debugView`** (enum: None, Steps, Normals).
- **The Stats panel** replaces the GPU panel. It shows:
  - samples, stage and scale
  - ms per frame and the cost estimate
  - the compile state, with the expanded size and the last compile time
  - the adapter

## Messages on node frames

- **`SceneManager.messages`** combines the codegen messages with the GPU compile
  messages.
  - GPU messages are mapped to nodes through `lineNodes`, offset by the line count of
    the kernel's header. They are stored as line numbers and remapped through the
    latest compile's `lineNodes`, so an undo doesn't leave them on dead nodes.
  - A message on a kernel line, outside the scene, is a renderer bug. It goes to the
    console and shows as one "internal" message on the Output node.
- **Finding the visible node.** A message's node may be deep inside a group instance,
  or a copy of a definition's node. The node to badge is the first node x on the current
  view level (`x.graph === view.currentGraph`) in a breadth-first walk over
  `counterpart(x)` and `groupOwner(x)`. At the root, that's the outermost instance. In a
  definition, it's the definition's own node.
- **The badge** (`src/editors/graph_editor/node_badges.ts`):
  - a dot at the right end of the frame header, red for an error and amber for a warning
  - its `title` lists the messages
  - it is appended to `frame.shadow`
  - it is resynced on every editor update. Each frame keeps a key, so unchanged badges
    aren't touched, and a frame rebuilt by path.ux gets its badge back.
  - A graph-level message (no node) shows as a label in the editor header.
  - Messages are deduped after mapping, because two instances of one definition each
    report their own copy.
  - `counterpart()` in `readprop.ts` is exported for the walk.
- **The Node panel** lists the selected node's messages in full.

## Testing

- **Unit tests:**
  - a golden per new node group: `primitives.wgsl`, `combine.wgsl`, `domain.wgsl` and
    `displace.wgsl`
  - Repeat and Twist param packing
  - camera math: the basis is orthonormal, an orbit round trip is identity, the pitch is
    clamped
  - the schedule model: the budget split, the 50 ms cap, the ×1.5 growth cap, the s
    choice
  - the badge target walk, headless, on a nested-group graph
- **GPU tools,** run while the app is up:
  - `tools/validate_wgsl.mjs` already picks up every golden. It also gets
    `--kernel`, which wraps each golden in the real preview kernel and builds the real
    pipeline.
  - `tools/lipschitz_check.mjs`: for each `lip_*.wgsl` golden (one small scene per node),
    a compute pass evaluates `sdf_root` on 64k random point pairs within a box. It
    reports the largest `|d(a) − d(b)| / |a − b|`. It fails above 1.0 + 1e-3, or above
    a node's documented safety factor. The point pairs are short (≤ 0.05 apart), so
    the value is close to the local gradient.
- **CDP smoke test:**
  - the default scene renders: a screenshot, and a pixel probe at the center that isn't
    the sky
  - an orbit op changes the image and resets the samples
  - a value edit resets and re-renders without a recompile; a node add recompiles
  - an Expression with a script error gets a red badge, and its tooltip has the message
  - `device.destroy()` recovers: the image comes back
  - after convergence the loop is idle (`_debug.renderStats().looping === false`)
  - `performance.now()` deltas show the UI thread isn't blocked while a 450-size
    pipeline compiles
  - **Visibility.** The rAF loop only runs while the window is visible. During the
    pressure test the page's `visibilityState` was `hidden` and rAF didn't fire, so the
    launcher adds `--disable-backgrounding-occluded-windows` and
    `--disable-renderer-backgrounding`.
- **`tests/golden/schema.txt`** is regenerated for the two new RenderSettings fields.
  The RenderEditor struct must keep its name: old files restore the camera through it,
  and the golden doesn't cover editor structs.

## Risks

1. **The phase state machine's divergence cost** on discrete GPUs is unmeasured. It only
   matched four loops on this iGPU.
2. **The cost model can misestimate** after a pipeline swap, even with the s = 8 cold
   start. The 50 ms per-dispatch cap is the backstop.
3. **The worst-case cap is conservative.** It can hold tile counts below what the
   average model allows on scenes with long marches. If that costs too much throughput,
   raise the 500 ms cap toward the ~2 s TDR limit.
4. **Badges in node frame shadow roots** depend on path.ux's NodeFrame internals. If
   path.ux rebuilds the shadow, the badge is re-added on the next update. A path.ux
   status API would be cleaner, as a later PR.
5. **Activity gating** misses changes made without input (scripts, timers). The kicks
   cover the known ones.

## Pressure test (2026-11-22)

A fresh agent tried to falsify the plan against the code, with GPU probes in the running
app. Every submit was under 5 ms.

### Survived

- **The twist bound,** checked against the Jacobian (σ = u + √(1+u²)) and by Monte Carlo
  at k = 0.3 and 1.0. The local Lipschitz value was at most 0.90, with no sign change
  inside any step ball.
- **The smooth intersect and subtract formulas,** and their material switching. The
  polynomial smooth min is exactly 1-Lipschitz, so plan 0002's "small overshoot" doesn't
  exist.
- **Displace** is 1-Lipschitz given an S-Lipschitz amount.
- **`eval_material` is the only other scene call site.** Shader nodes can't call sdf
  (compile.ts refuses `sdfAt` outside the implicit graph).
- **WebGPU limits:**
  - 8 storage buffers in the fragment stage (Risk 3 is closed)
  - 65535 workgroups per dimension, where 4K needs about 2040 tiles
  - `timestamp-query` present
  - a binding size of about 2 GB
- **The RenderEditor STRUCT** can take a new field. `inlineRegister` merges the parent's
  fields and keeps the name `RenderEditor`, and `newSTRUCT` runs the constructor, so a
  missing field keeps its default.
- **The badge walk** reaches the right node for nested copies, instance levels and
  definition levels. The frame shadow is the right place for the badge, because
  `_syncHeader` rewrites the header's text.
- **Device loss semantics.**
  - `destroy()` reports `destroyed`, and a pending `mapAsync` rejects.
  - An adapter can't be reused, so requesting a new adapter on every init is right.

### Broke, and how the plan changed

- **The Bend bound was too small** by up to 1.25×. Bend's Jacobian is not a shear. It
  now uses `L = 1 + |k|(r + |dc|)`, which showed no overshoot.
- **"Repeat is exact when the shape fits its cell" was false.** An off-center sphere
  overestimated 18×. Repeat gains Check neighbors (on by default). A disabled axis
  packs 0, not infinity.
- **The step-ball argument was wrong,** because the march steps by the root's d, which
  can exceed |dc| under Intersect. It is replaced by a contradiction argument that holds
  for any root.
- **A dropped non-finite sample blocked convergence** forever. Convergence now counts
  rounds on the CPU, the sample index is the tile's round, and the sun inputs are
  guarded.
- **Timing by `onSubmittedWorkDone` was biased** (3 to 5 ms of latency, and 40 ms for the
  first submit after a pipeline build). Timestamps are primary. The fallback subtracts
  an idle floor, and the first measurement after a swap is discarded.
- **The 50 ms per-dispatch cap didn't bound a submit,** and predicted only average cost.
  Both an average and a worst-case prediction are now capped per submit.
- **A bubbling activity listener missed every path.ux drag.** It now uses capture.
- **An equal-hash compile kept stale slots,** so after File → New, a reload or an undo,
  edits stopped reaching the GPU. The new slots are now always adopted.
- **An idle loop never restarted** after a pipeline build or a device loss. Both kick
  now.
- **`getGpu()` cached a rejected promise,** so Retry couldn't work. It now clears it.

### Gaps the plan missed, now added

- what an out-of-steps march means
- a display fallback that doesn't need the camera
- the low stage is tiled too, for scenes too slow even at s = 8
- one dispatch per view, with per-view buffers, so writes in a submit don't conflict
- hysteresis for s
- the budget tied to the rAF interval, and two frames in flight
- the view lifecycle, and compiling with no render editor open
- camera op cancel, chorded right-clicks and middle-click autoscroll
- deduped messages, and GPU messages stored by line
- bitwise diffs of params and uniforms
- a minimum params buffer size
- window visibility for the CDP tests
- the schema golden

### Still unverified

- the state machine's divergence cost on discrete GPUs
- the real tile-to-tile cost spread, and UI smoothness with 12 ms of compute per frame
- whether async group work can finish more than 500 ms after the last input
- whether the 1.4 s loss was the Windows TDR or Chromium's GPU watchdog. Either way the
  submit total is what gets capped.

## Phase 4 results (2026-11-22)

### Where the implementation differs from the plan

- **Twist and Bend bounds.** The plan divided by the stretch at the current point. That's
  too optimistic in the far field, where the stretch grows along the step. Rays aimed at
  the sky then crawled and ran out of steps, which showed as stripes near the horizon.
  - `sdf_warp_step` (in the prelude) takes the largest step x with x·(1 + k(r + x)) = |d|,
    which accounts for the stretch growing over the step.
  - `sdf_warp` adds a second bound, r − reach, outside a cylinder around the axis. The
    cylinder's radius comes from a new **Reach** prop (default 3), because a warp can't
    move a point farther from its axis.
  - `tools/lipschitz_check.mjs` passes for twist_far and bend_far, which sample at 60
    units.
- **Repeat.** Spacing and count are props, not sockets: the neighbor check needs to know
  which axes repeat when the shader compiles.
- **Torus.** There's no minor ≤ major clamp; a self-intersecting torus is still a valid
  distance bound.
- **Tile epochs instead of clears.**
  - A tile's first round overwrites its pixels.
  - The display shows a tile only when its epoch matches the current seed.
  - So a reset costs nothing on the GPU.
- **Iteration stats.** The kernel sums iterations into a workgroup atomic and adds it to
  the stats buffer once per workgroup, not once per thread.
- **Exhausted marches.** A march that runs out of steps counts as a hit only within
  0.002·t of the surface (the plan said 0.02·t). The wider margin turned near misses
  around the warped shapes into a striped shell.

### Bugs found during the smoke tests

- **The render loop never went idle.** It submitted an empty command buffer every frame.
- **Corrupted tiles after a reset.** The tile picker could pick the same tile twice in
  one dispatch (see docs/debugging.md).
- **The render canvas overflowed its area** by the header's height.

### Verified in the app

- Orbit drags drop to the low-resolution stage, push nothing onto the undo stack, and
  converge again afterward.
- A value edit resets accumulation without a recompile.
- A node add recompiles.
- An Expression with a bad script shows a red badge whose tooltip carries the parse error.
- After `device.destroy()`, the GPU comes back, recompiles and converges.
- The shader build doesn't block the UI: the longest frame during a 60-node build was
  111 ms.

### Not done

- **Path tracing and the denoiser.** Path Trace mode shows the preview, with a note in
  the Render panel.
- **The plan's unverified items** are still unverified: divergence cost on discrete GPUs,
  and the cost spread between tiles.
- **Graph editor sync is slow.** The first sync after building a 60-node graph took
  5.3 s. path.ux's slider calls `getBoundingClientRect` from `_redraw` (through
  `overArrow`), which forces a layout per slider. This needs a fix in path.ux.
