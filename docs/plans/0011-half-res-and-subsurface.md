# 0011: Half resolution and subsurface scattering

Status: implemented. The pressure test revisions below, and the "Changes made while implementing" section, supersede the sections above where they differ.

## Half resolution

- New per-file setting `RenderSettings.resolution` (enum `RenderResolution`: FULL = 0, HALF = 1),
  appended to the end of the `implicit.RenderSettings` struct, so old files load with FULL.
- A view renders at `ceil(canvas / k)` where k is 1 or 2. Everything inside `RenderView`
  (stages, tiles, accumulation, guides, denoiser, cost model) already works from `width` and
  `height`, so only two places change:
  - `RenderView.update` derives `width`/`height` from the canvas size and `k`, so toggling the
    setting goes through the existing resize path (reallocate, reset).
  - The display pass maps a canvas pixel to render space by dividing by k. At k = 1 the display
    shader's behavior is unchanged. At k = 2 the full region is read bilinearly (four taps, each
    checked for a fresh tile and a sample, like the low region already does), and the low region's
    position is divided by `k * scale`.
- The display uniform carries k in `opts.y`.
- The camera's aspect comes from the render size, so a one pixel rounding difference stretches
  the image by under a pixel.
- Stats panel says "Half resolution" and the render size.
- Cost: a quarter of the pixels, so a quarter of the GPU time per sample.

## Subsurface scattering (principled surface)

Design: random walk SSS through the SDF volume, in the path tracer; a wrapped-diffuse
approximation in the preview.

- Principled gets two sockets: `subsurface` (weight 0..1, default 0) and `subsurfaceRadius`
  (mean free path in scene units, default 0.2). The base color is the multiple scattering albedo.
- `Surface` gets two fields appended: `subsurface`, `sss_radius`. Every constructor is updated
  (prelude default and mix, Principled, Emission).
- Codegen emits `const SUBSURFACE = true/false` in the prelude. It is true when some Principled
  node has its `subsurface` socket linked or defaulted above 0. When false the walk compiles out
  and scenes without SSS cost nothing and keep their iteration budget. The renderer also reads the
  flag, to add walk iterations to `maxIterations`.
- BSDF: the diffuse lobe splits into plain Lambert (weight 1 - subsurface) and an SSS lobe.
  `Bsdf` gets `sss` (vec3 weight, no base color) and `p_sss` (lobe chance). `bsdf_eval` leaves the
  SSS lobe out and its pdf uses `1 - p_spec - p_sss` for the diffuse lobe.
- Path kernel: the single `sdf_root` loop gets a fourth phase `PH_WALK`.
  - Entering: the lobe pick `u_pick.x` in `[p_spec, p_spec + p_sss)` chooses SSS. The sun is still
    sampled at the entry vertex for the other lobes. Throughput is multiplied by
    `sss / p_sss`. The walk starts 2 eps inside the surface (below the hit's own distance), heading
    along a cosine sample about -N. No bounce is counted for entering.
  - Each iteration: with `room = -d`. If `room < eps`, the walk has left: go to `PH_NORMAL`
    with an `exiting` flag. Otherwise, if the distance to the next scattering event is under
    0.9 room, move there, multiply throughput by the single scattering albedo, take an
    isotropic direction and a new exponential distance. Else move 0.9 room and subtract it.
  - Single scattering albedo: van de Hulst's inversion of the multiple scattering albedo
    (Chiang et al. 2016): `a = 1 - (4.09712 + 4.20863 A - sqrt(9.59217 + 41.6808 A + 17.7126 A^2))^2`.
  - Exit vertex: skips `eval_material`, emission and guides, uses a Lambert Bsdf of albedo 1 and
    samples the sun and a cosine bounce as any vertex does, at the entry's depth.
  - Roulette in the walk when throughput is small, and a hard cap on walk iterations.
- Preview kernel: wrapped diffuse for the SSS part: `(n.l + w) / (1 + w)`, tinted warmer by the
  base color at the terminator, with no walk.
- Refraction and the specular layer at the exit are ignored. The entry's specular lobe takes its
  Fresnel share first, so energy stays under 1.

## Test plan

- `render_model.test`: `maxIterations` with and without SSS.
- `codegen.test` and goldens: `SUBSURFACE` flag, and the new `Surface` shape.
- `materials.test`: the node's new sockets and the flag.
- Fake GPU render sim: half resolution allocates a quarter of the pixels.
- Running app: `path_check`, `validate_wgsl --kernel`, a screenshot of a SSS sphere in both modes,
  and a furnace-style check that a white SSS sphere does not gain energy.

## Pressure test (fresh subagent, read-only)

Survived:
- Render size is read from the canvas in one place (`view.ts` update); camera aspect and cone come from the region.
- Trailing struct field: old files load with FULL (precedent: `clampIndirect`, `useBlue`, `blueMethod`; all four fixtures predate it).
- `Bsdf` has one construction site. No `Surface` constructor in `src` outside the ones listed. No dual-number or expression code builds one.
- A fourth phase fits the single `sdf_root` call site, with edits to the phase test and the `q` update.
- `|d|` is a lower bound on the distance to the surface from inside (1-Lipschitz nodes; scaled nodes only shrink it). The walk uses `d`, never `near`.
- The pdf/MIS bookkeeping with a third lobe is unbiased.

Broke, and what changed:
- The display change is bigger than "divide by k": the denoised read is per pixel too, taps need clamping, stale and empty taps must be skipped, and a pixel with no fresh tap falls through to the low region. The fake GPU's display mirror (`tests/sim/fake_gpu.ts`) must change with it. Revision: the plan's display section is the four-tap version above, the fake mirror and a resize test with odd sizes at half res are added, and `k` joins the display key (a 1 px canvas doesn't resize).
- Omissions fixed: a UI control (both kernels), per value enum descriptions, the stats text (`scale * k` and the render size), `docs/user-guide.md`, `tests/golden/schema.txt`, regenerating samples.
- `ctx.read("subsurface")` reads a prop, not a socket default. Revision: read `in:subsurface` and pair it with `ctx.linked`. A new `ctx.usesSubsurface()` (like `scalesDistance`) sets the compiler's flag, which becomes `CompiledScene.subsurface`, `LivePipeline.sss` and the prelude constant. Each crossing of 0 on the slider rebuilds the pipeline once.
- The `path_check` tools hand-write `Surface(...)`. Revision: the two new fields go last and every call in `tools/path_check/` gets them.
- `finite_surface` also checks the new fields; the guide color and the Albedo debug view use an albedo that includes the SSS lobe.
- The SSS pick happens before `alive = e.pdf > 0`, since a pure SSS surface has no other pdf. The shadow stop branch goes to `PH_WALK` when the pick was SSS, so the walk's state survives the entry's shadow ray.
- `maxIterations` has no scene access. Revision: `maxIterations(kind, bounces, sss)` adds 1536 when the scene has SSS (a path with one walk needs more than 1024 even at 1 bounce). `FrameUniforms.pack` and `RenderView` take the flag from the live pipeline.
- A fixed start offset of 2 eps can leave the walk outside the surface, which exits at once as a white vertex. Revision: the normal taps' mean is `d(P)` to first order, so the walk starts `max(d_P, 0) + 2 eps` inside. The exit's `leave` offset adds `max(-d_P, 0)` for the same reason (a deeper exit would hit its own surface and kill the path).
- A walk with no scattering event (thin plates, edges) exits brighter than the base color. Revision: zero-event exits multiply by the base color.
- The cap was undefined. Revision: at the cap (scatter events or iterations) the walk is abandoned and the path becomes plain diffuse at the entry point: throughput is restored to its value before the walk, times the base color, and shading goes on at the entry point as an exit. That is also the right limit as the mean free path goes to 0. The radius is clamped to at least 0.002.
- Variable `rnd2` counts per pixel break the blue noise bookkeeping. Revision: the walk draws one `rnd2` pair at entry, which seeds a private pcg stream for all of its distances and directions.
- `face_viewer` would bend the exit normal inward. Revision: the exit vertex uses the raw outward gradient as its V.
- The Emission constructor sets the new fields to 0 and 0.2.

## Changes made while implementing

- The cap fallback above (diffuse at the entry, with the base color's weight) measured 5% too bright for a plane at albedo 0.9, and dropping capped walks measured 7% dark for a white ball. A CPU simulation showed that capped walks truly return about 0.2 of their weight at albedo 0.9 and about all of it at 1. The fallback is now: come out at the entry, weighted by `exp(-depth sqrt(3 (1 - albedo)))` (diffusion theory, 0.24 against a measured 0.31 at albedo 0.9). Plane and furnace checks are within 0.7%.
- The exit threshold and the start depth are `min(camera dependent eps, 0.02 mean free path)`, at least 2e-5. With the camera dependent eps alone a radius of 0.02 rendered 13% dark.
- Checks added to `tools/path_check`: a subsurface plane under the sun returns its color (albedo 0.3, 0.6, 0.9; radius 0.02, 0.2), and a white one in a white sky disappears (ball at radius 0.02, 0.2, 1; twisted box). Both fail on a kernel whose walk albedo is scaled down.
- A sample, "Subsurface", shows wax, jade and a thin sheet of skin.
- Regenerated: `tests/golden/schema.txt`, the WGSL and Lipschitz goldens, `docs/node-reference.md`, and every sample. The `shader_nodes` golden scene has a subsurface weight so that the walk is validated on the GPU by `tools/validate_wgsl.mjs --kernel`.
- Per channel radii (added afterwards): `subsurfaceRadius` is a vector, and `Surface.sss_radius` a vec3f. Each walk picks one channel with probability 1/3 and runs with that channel's radius and albedo, weighted 3 in that channel and 0 in the others. That is unbiased per channel, and keeps one `sdf_root` call site and one walk phase, where mixing channels in one walk would need the free flight sampled by a mixture of distances. The cost is color noise. Equal radii skip it. A check puts radii 0.02, 0.2 and 1 on a plane under the sun and each channel returns its color within 0.5%.
- Not done: refraction at the entry and exit, and the exit vertex's own material (it uses the entry's base color).
