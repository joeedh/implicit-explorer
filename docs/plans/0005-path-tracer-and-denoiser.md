# Plan 0005: Path tracer and denoiser

Status: implemented. See Results for what changed while building it.

Phase 6 of plan 0001. It builds on plans 0003 (preview renderer) and 0004 (materials).

## Goal

- **Path Trace mode** works. Today it shows the preview. It's a progressive path tracer with
  global illumination: bounced light, sky light, light from emissive surfaces, reflections and
  soft sun shadows.
- **A denoiser** that runs once the sample target is reached.
- **Debug views** that plan 0001 listed and phase 4 left out: material, albedo, depth, slope.
- **Both modes share the reflection code,** so they agree about direct sunlight. This changes
  how the preview looks (see Reflection model).

Out of scope:
- transmission, subsurface and textures
- sampling emissive shapes directly. Light from them is found by chance, so small bright ones
  are noisy.
- denoising before the sample target is reached
- a stochastic Mix Surface. It stays a blend of settings.

## Kernels

`src/render/kernels/`:
- `common.ts`: what both kernels share: constants, the hash, `tet`, the sky and the sun disk,
  `heat`, `finite3`
- `bsdf.ts`: the reflection model
- `preview.ts`: as today, using the two above
- `path.ts`: the path tracer
- `denoise.ts`: the filter

### Reflection model (`bsdf.ts`)

- **GGX** with height-correlated Smith masking, alpha = roughness², roughness at least 0.03.
- **Fresnel** as in the preview: `f0`, and `f90 = clamp(50 · max(f0))`.
- **Multiple scattering** scales the specular by `1 + f0 (1 / E − 1)`, where E is the share of
  light a white GGX surface reflects in one scattering. Without it rough metals lose up to 70%.
- **Diffuse** is Lambert, scaled by one minus the specular's total reflection at the view
  angle. This is not reciprocal. It conserves energy, which the preview's `1 − F(h·v)` doesn't
  at grazing angles.
- **E and its Fresnel part come from a table:** 32 × 32 over `cos^(1/3)` and roughness, in a
  uniform buffer that both kernels bind. The CPU fills it once at startup (about 80 ms at 1024
  samples an entry; fewer is enough). Bilinear error on separate points down to cos = 0.001:
  RMS 0.001, worst 0.026.
- It works in a local frame (z is the normal). D is computed from the half vector's x and y,
  because `1 − z²` loses its precision at low roughness.
- **Sampling:** visible normals (Dupuy and Benyoub's spherical caps) or cosine, chosen by the
  share of reflected light. Evaluation returns the combined density.

**The preview uses it too, and visibly changes.** White metal lit from 45° gets 1.4× brighter
at roughness 0.5, 2× at 0.8 and 2.8× at 1.0. A dielectric seen at 80° with the sun behind the
viewer gets up to 40% darker. The ambient term keeps its form, with the new diffuse:
`diffuse + 0.25 · f0`.

### The path (`path.ts`)

One loop, with three phases: ray, normal, shadow ray. Each iteration makes one `sdf_root` call.
Shading happens when the normal phase ends. For each hit:

1. Add the emission.
2. Stop after `maxBounces` scatterings. So 1 bounce means direct sun, and one more ray that
   can reach the sky or an emitter. Also stop when the throughput is zero.
3. Sample a direction in the sun's cone, and remember its contribution until the shadow ray
   has been traced. No shadow ray is traced when the contribution is zero.
4. Sample the surface for the next ray. From bounce 3 on, Russian roulette with survival
   `clamp(max(throughput), 0.05, 0.95)`.
5. A ray that misses adds the sky, and the sun's disk.

Light sampling and chance hits of the sun are combined with the power heuristic. The camera
ray sees the disk at full weight.

- **The sun's radiance.** A white surface facing the sun reflects radiance `sunStrength` (that's
  what the preview does today). So the disk's radiance is `strength / sin²(angle)`. The
  preview's `sky_radiance` divides by a further π, which is wrong. It's fixed, with no visible
  change at the default size, because samples are clamped to 64.
- **Small suns.** `k = 1 − cos(angle)` comes from the CPU as `2 sin²(angle / 2)`. The disk test
  compares the cross product with sin². A sampled direction gets its sine from
  `sin² = u k (2 − u k)`.
- **Iteration cap:** `clamp(256 · maxBounces, 1024, 4096)` per sample, from a uniform. A path
  that reaches it keeps what it has.
- **Distances along the path.** Only the camera ray's hit distance and normal spacing use the
  pixel's size. With T the first hit's distance, later vertices use a normal spacing of
  `max(1e-4, 4e-4 T)` and a hit distance of `max(2e-5, 4e-5 T)`.
- **Leaving a surface.** A ray starts at `P + 2 · spacing · N`, with that spacing at every
  vertex. Its first distance d0 sets a ceiling of `0.25 · d0` on the hit distance, for that
  ray. Otherwise a shape with scaled-down distances (Twist, Bend) would hit itself at once.
- **Running out of steps** counts as blocked for a bounce or shadow ray, and ends the path.
  Those get 384 steps. For the camera ray it's 256 and as today.
- **Later rays overstep** by 1.6 times the distance while consecutive spheres touch. When they
  don't, the ray goes back, and takes steps of 0.9 from there. The camera ray always does.
- **Normals facing away** from the ray are bent to just face it.

### Fireflies

- **Reflections widen after a rough bounce.** A vertex uses at least roughness
  `0.5 · max(roughness of the bounces so far)`, where a diffuse bounce counts as 1. A mirror
  seen directly, or through other mirrors, stays sharp. A caustic gets blurry.
- **`clampIndirect`** (default 0, off) is there for what's left. It applies to light that
  scattered at least twice: light found by the first scattered ray counts as direct. Both
  halves of a sun estimate use the same count.
- **What the camera sees directly** is clamped to 64, as today, so the sun's disk antialiases.
  Indirect light isn't.
- **A non-finite surface** ends the path there, as if it were black. A non-finite sample is
  still dropped, and its guides with it.

### Guides

A buffer of two `vec4f` per pixel, summed, and divided by `accum.w` when read:
- total reflected color (diffuse plus specular) plus emission, clamped to 0.02..1, and the
  square of the sample's luminance over that color's luminance
- the normal and 1 / z depth. Depth along the camera's axis, not along the ray: only that is
  linear in screen space on a plane.

They come from the first vertex that isn't a smooth metal (metallic above 0.5, roughness below
0.2), tinted by the mirrors on the way and with the path's length as its distance. A miss adds
color 1 and zeros. Depth is at least 1e-3, so a camera inside a shape stays finite.

Only the full stage writes them. The first round overwrites, and zeroes them for a dropped
sample.

### Denoiser

Runs once, when every tile has reached the target. An edge-avoiding à-trous filter, as in SVGF
but without the temporal part:

1. **Prepare:** divide the mean color by the mean guide color. Estimate the variance of the
   mean from the guide's squares. With one sample, the variance is 1.
2. **Five passes** of 5×5 taps, spaced 1, 2, 4, 8, 16. The weights are:
   - normals: `dot^64`
   - 1 / depth, against its linear prediction, so a grazing floor isn't an edge
   - luminance: `exp(−|Δ| / (2 σ))`, σ from the 3×3-blurred variance, which the filter also
     propagates
3. **Limit:** a pixel moves at most one standard error (3×3-blurred) from its noisy value, per
   channel. This is what makes it safe at high sample counts.
4. Multiply the guide color back in.

- **Copied through, and left out of their neighbors' sums:** pixels that only see the sky,
  pixels with no samples, and pixels whose color divided by the guide color is brighter than
  `16 · 2^−exposure`. Without the last, the sun's reflection smears.
- A change of exposure runs it again, and the old result shows until the new one is done.
- Two `vec4f` working buffers per pixel and the result as three halves, 40 bytes, allocated when
  first needed. If that fails, the noisy image stays and the Stats panel says so.
- **One pass per frame,** and in strips when the canvas is above 2 megapixels.
- `src/render/denoise.ts` has a `Denoiser` class per view. Its key is the seed, the total
  rounds over all tiles and the exposure. A reset, a resize or a new round drops the result or
  the run in progress.
- Turning Denoise off shows the noisy image, and on runs the filter. Neither resets. Guides are
  written whether it's on or not, so that turning it on later works.

## Renderer changes

- **`SceneManager`** takes a kernel kind, `preview` or `path`. The kind is `preview` whenever a
  debug view is on.
  - The live scene has one params buffer and up to two pipelines, built when first wanted.
  - A finished pipeline bumps `serial` whenever it goes live, from a build or from the cache.
    Otherwise samples of both kinds would mix.
  - A build in progress isn't discarded when only the kind changes. Builds are tracked by kind
    and hash, and so are failures and `buildError`. Going back to a pipeline that works clears
    the error. That last part is a bug today: break a shader and undo, and the error stays.
  - Until the wanted pipeline is ready, the old one keeps rendering. The view, its frame
    uniforms and the display pass's debug flag all follow the live pipeline's kind.
- **`RenderView`**
  - The target is `targetSamples` or `previewSamples`, by live kind.
  - A change of kind allocates or frees the guides and rebuilds the bind groups, which today
    only a resize does. Group 1 gets binding 5 (guides, or a placeholder for the preview) and
    6 (the energy table). `detach` frees all of it.
  - `Frame` grows `pt: vec4f` (bounces, clamp, whether to write guides, k) and the iteration
    cap, before `misc`, so that the change key sees them. They're zero in the preview, and
    `aoStrength` is zero in `path`, so settings of the other mode don't reset.
  - The denoiser has its own trigger in the frame loop and counts as in flight. It isn't part
    of `hasWork()`, which would give it a share of the trace budget. The loop stays awake until
    it's done.
- **Tile size and the timeout.** A dispatch covers at least one tile, so the 500 ms cap can't
  hold if one tile can exceed it.
  - The tile edge becomes 64, 32 or 16 pixels, per view. A reset picks the largest whose worst
    case fits the cap. A new pipeline starts at 16, and retiles after its first measurements.
  - The display shader's tile size becomes a uniform, and the epoch buffer is sized for 16.
  - The worst case uses the kind's own cap: 361 iterations, or the path's uniform.
  - The cap is shared among the views in a submit.
- **The low stage** of a path traced view renders with the scene's preview kernel, so moving the
  view isn't noisy. Right after a new path kernel goes live, the preview one is built too if it's
  missing. Until it's there and measured (plan 0006, The moving preview), the low stage path
  traces.
- **The display pass** gets the denoised buffer and a flag.

## Settings and UI

- `RenderSettings.clampIndirect` (float, default 0 = off), new.
- `DebugView` gains:
  - Material: a hashed color per id
  - Albedo: the guide's reflected color
  - Depth: `1 / (1 + 0.2 t)` as gray
  - Slope: the distance field's measured gradient, 0 to 1 as a heat color. It shows where a node
    scales distances down. Sharp and rounded edges also read below 1.
- The Render panel shows only the settings in effect: preview samples and AO strength when the
  kind is `preview` (also with a debug view in Path Trace mode), or path samples, bounces, clamp
  and denoise. The "comes later" note goes away.
- The Stats panel shows when the image has been denoised.
- Tooltips on all of them. The Geometry node's View tooltip says that after a bounce it points
  to where the ray came from.

## Testing

- **Vitest:** the kernel kind, the worst case and tile size, the denoiser's key, the error
  state of failed builds, the energy table, old files loading with the new setting, `schema.txt`.
- **`tools/path_check.mjs`** (GPU, with the app up). It bundles the kernels from source with
  esbuild, runs one GPU job at a time, keeps every submit under 150 ms, and uses the default
  settings unless a check needs others:
  - the white furnace over a grid of roughness, metal and specular, at 1°, 2° and 4° above the
    surface as well as head-on
  - white furnaces of a whole scene and of a twisted box
  - sun by light sampling, chance, and both, at 0.05°, 1°, 10° and 45°
  - the analytic plane
  - a closed room's brightness at three canvas heights, and a closed unlit room that must be
    black
  - a lamp scaled 1 to 40×: the light on the floor scales with it
  - preview and path agree in direct sun: matte to roughness 0.3, sun of 0.5°, sky off
  - a camera inside a shape, infinite emission, and black surfaces: everything finite
  - the denoiser against the noisy image on the pressure test's scenes, 1 to 1024 samples
  - each check is shown to fail on a deliberately broken kernel
- **`tools/validate_wgsl.mjs --kernel`,** which plan 0003 listed but wasn't built: each golden
  with both real kernels.
- **In the app:** mode switching during and after builds, a debug view in path mode, undo of a
  broken shader, convergence and idling, the denoise toggle, raising and lowering the target, a
  resize while denoising, device loss in path mode, two views, orbiting in a room, and the UI's
  responsiveness while a path traced scene accumulates.

## Risks

1. **The denoiser softens perfect mirrors:** up to 1.4× the noisy error in the mirror scene,
   where that error is already small. It's the only test scene where it ever loses.
2. **Widened reflections blur caustics** and move a little energy: 0.1 to 0.6% of mean
   brightness in three scenes.
3. **Noise while orbiting,** indoors above all. This happened; see Results.
4. **Cost of the small offsets:** about 15% more evaluations outdoors. In a closed room, up to
   1.6 to 2.7× the plan's first draft, depending on resolution.
5. **Blocked exhausted rays lose light** near strongly warped shapes: 0.6% in the white furnace
   of the twisted scene.
6. **Divergence on discrete GPUs** is still unmeasured.
7. **Memory:** 16 bytes per pixel for the image, 32 for guides and 40 for the denoiser. At 4K
   that's about 730 MB, plus the low region.
8. **The GPU process crashed once** during the pressure test, with two GPU jobs running, one of
   them a 2970-step scene. The cause isn't known. Builds near `SIZE_LIMIT` took 25 s.

## Measurements (2026-11-23, NW 0.115, Intel Xe3 iGPU)

A prototype kernel ran in the app's WebGPU on four scenes compiled by the app: `open` (a plane
and three spheres, one glowing), `room` (a box lit by a ceiling lamp and the sun, 8 bounces),
`big` (45 spheres, 137 steps) and `twist` (a twisted box on a plane). Absolute times are rough:
other programs were using the machine.

- **Loop structure.** One flat loop against an outer loop over bounces, with the same call
  sites, in rotating order with a control (0.98 to 1.03): the flat one takes 11 to 20% less
  time, and builds in 290 ms against 855 (`open`) and 250 against 404 (`room`). `big` is equal.
  The images are identical. The pressure test's rerun agrees (7 to 11%).
- **Cost:** 24 to 180 ms per megapixel-sample before the new offsets. It flattens out after
  about 8 bounces.
- **Sampling.** Owen-scrambled Sobol points in padded 2D pairs. Error against white noise at
  16, 64 and 256 samples: `open` 0.70, 0.63, 0.62; `big` 0.82, 0.77, 0.76; `room` 0.95, 0.85,
  0.80, where it costs 21% more time. So `room` breaks even at about 50 samples. Limiting it to
  the first bounces saved almost nothing. **The path tracer uses it everywhere.**
- **Offsets.** A closed lit room, whose converged value is about 0.402:

  | | height 48 | 192 | 480 |
  |---|---|---|---|
  | first draft | 0.610 | 0.474 | 0.429 |
  | fixed small spacing | 0.403 | 0.402 | 0.402 |

  The unlit room with 0.1 walls leaked 8.6e-2 of the sky at height 60, and now 0. The dark
  contact patches under touching spheres went away as well.
- **Iteration cap.** A closed room with a 180°-per-unit twisted box, albedo 0.95: caps from
  1024 up give the same image to 8 bounces, and from 4096 up at 64.
- **Fireflies.** Error of the gloss scene at 16, 64, 256, 1024 samples: 0.033, 0.030, 0.031,
  0.030 with nothing done; 0.018, 0.0085, 0.0040, 0.0020 with a clamp of 10, which also loses
  2.2% of the light; 0.017, 0.0082, 0.0040, 0.0021 with widened reflections, and 0.6% more.
- **Denoiser,** CPU prototype at 200 × 150. Error relative to the noisy image:

  | scene | 1 | 4 | 16 | 64 | 256 | 1024 |
  |---|---|---|---|---|---|---|
  | mirror sphere, checker floor | 0.94 | 0.98 | 1.06 | 1.23 | 1.33 | 1.42 |
  | metal floor, two roughnesses | 0.78 | 0.71 | 0.73 | 0.81 | 0.90 | 0.98 |
  | emissive checker | 0.54 | 0.58 | 0.56 | 0.59 | 0.65 | 0.76 |
  | fine texture | 0.76 | 0.73 | 0.66 | 0.63 | 0.68 | 0.77 |
  | open | 0.55 | 0.58 | 0.63 | 0.70 | 0.79 | 0.90 |
  | room | 0.75 | 0.59 | 0.41 | 0.43 | 0.47 | 0.58 |
  | twist | 0.49 | 0.58 | 0.60 | 0.66 | 0.77 | 0.87 |

  On the GPU (pressure test): about 10 ms per pass at 1080p, up to 25 ms at spacing 16.
- **Correctness:**
  - the white furnace is within 1.6% at four angles down to cos 0.37, with an earlier fit of E
    instead of the table
  - sun by light sampling, chance and both agree within 0.5% where each is usable
  - the analytic plane gives 0.60000
  - the smallest sun was 7 to 11% off with a dot-product disk test, and 3% noisy around the
    right value with the cross product

## Results (2026-11-23)

### What changed while building it

- **Grazing reflections were dark.** With 256 steps and exhausted rays counting as blocked, a
  smooth floor seen up close at 1° and 2° lost 62% and 39% of its light, and white scenes lost
  0.45%. The oversteps and the 384 steps bring that to 9%, 2% and 0.10%. They also make 13 to
  19% fewer evaluations in four of five scenes, for equal or less time than the 256 plain steps.
- **The denoiser's result has its own buffer.** With two, rerunning it for a new exposure would
  overwrite the image on screen.
- **"Too bright" is measured on the divided color,** as in the prototype. By the pixel's own
  brightness, the denoiser is worse than the noisy image on dark plastic: 1.15 against 0.73 at
  64 samples.
- **Cost estimates are weighted by dispatch size.** The timestamps are as coarse as 0.1 ms, so
  with 16-pixel tiles a tiny dispatch could pick the tile size for the rest of the session.
  The size is also chosen again after a resize.
- **The low stage renders the preview.** Path traced, a moving view of `room` was one sample per
  pixel at 1/8 resolution, nearly all noise. Now it's the preview at 1/2 or 1/3. Cost estimates
  and tile sizes are kept per kernel, and survive a switch of mode.
- `PipelineCache` (`src/render/pipeline_cache.ts`) holds the build states, headless and tested.

### Measured, with the kernels the app runs

`tools/path_check.mjs --full --self-test` passes, and each of its 13 broken kernels is caught:

- white surface: within 2% at 20° and up, within 5% down to 2°, worst 9% at 1° and roughness 0.1
- white scenes: 0.9990 matte, 0.9993 with the twisted box
- analytic plane: 0.6000 at sun sizes of 0.05°, 1° and 10°
- sun by light sampling, chance and both: within 0.14% of each other
- closed room: 1.004 and 0.999 at heights 48 and 192, relative to 480; unlit rooms exactly 0
- a lamp's light scales by ×10, ×40 and ×400 to 4 digits
- preview and path in direct sun: within 0.3%, metals too
- the denoiser on the GPU gives the CPU prototype's ratios within a few percent

In the app (953 × 1473, Intel iGPU):

- 35 ms per megapixel-sample in `open`, 260 to 340 in `room` with 8 bounces; so 256 samples of
  `open` take 20 s, and 64 of `room` 36 to 53 s. Other programs were using the machine.
- A 677-step scene: no dispatch over 80 ms, on a new pipeline, after orbits, and at 16, 32 and 64
  pixel tiles. Builds took 3 to 4.4 s.
- Frame intervals stay at 16.7 ms (median), 31 ms (95%), while `room` accumulates or orbits.
- Checked: mode switches during and after builds, debug views in path mode, a broken shader put
  right, denoise on and off, exposure, raising and lowering the target, a resize while
  denoising, a 1 × 1 canvas, two views, device loss, rapid switching, an old file.
- The preview's build time is unchanged (0 to 10%).

### Still open

- **Moving shows the preview's lighting,** which has no bounced light. An indoor scene visibly
  changes when the view stops.
- **Scenes in Path Trace mode build two kernels.** Usually one follows the other, but switching
  modes or editing during a build can run both at once.
- **The low region costs 16 bytes per canvas pixel in Path Trace mode,** where it was 4: 133 MB
  instead of 33 at 4K.
- **Fast GPUs show the preview too.** A scene cheap enough to path trace at full resolution while
  moving used to; now it shows preview lighting until it stops.
- Discrete GPUs, 4K denoising and scenes near `SIZE_LIMIT` are still untested.

## Pressure test (2026-11-23)

A fresh agent tried to falsify the first draft, with the prototype and its own GPU probes.

### Survived

- Flat loop, iteration counts, Sobol ratios, and the sun's radiance formula.
- White furnaces of whole scenes, in metal too (the draft only tried Lambert).
- f32 sums at 65536 samples: variance right to 0.1% on noisy pixels.
- 6 storage buffers per stage, buffer sizes, and the memory estimate.
- One denoise pass per frame. 4K would be a visible hitch, hence the strips.

### Broke, and changed the plan

- **The clamp of 10** dimmed ordinary lamps and skies: lamp ×40 gave 3% of its light. It also
  broke the sun estimate, since only the chance half was clamped. Now off by default, applied
  from the second scattering, with widened reflections instead.
- **"A denoiser weight of 2 is never worse"** was false: 3× worse for a mirror at 256 samples.
  Fixed by the limit, the copied bright pixels, the demodulated variance and guides that follow
  mirrors. Two half-buffers, the agent's suggestion, measured no better than the squares.
- **Offsets that grew with the path** leaked light and tied brightness to the resolution.
- **The timeout cap** didn't hold for one tile: 1.2 s at 902 steps, by measured cost. Now smaller
  tiles and a lower cap. The cap also throttled light scenes to 30 to 50% of their budget, which
  the lower cap eases.
- **A camera inside a shape** made the whole denoised image NaN.
- **"The preview changes slightly"** was false. It's stated above now.
- **The energy fit** had a pole at cos 0.031 and errors of 0.12 below it, outside its test grid.
  Replaced by the table.
- **Exhausted rays** counted as sky: 2 to 59% leaks in closed rooms with warped or displaced
  shapes.
- **1 / distance isn't linear** in screen space on a plane. 1 / z depth is.
- **The state handling:** errors per kind, builds discarded by a mode switch, `serial` on cached
  pipelines, debug views during a switch, the change key, bind groups, the denoiser's key and
  trigger, and the panel with a debug view on.

### Not verified

- The revised kernel as a whole: the changes were measured as patches to the prototype. The
  table, the dynamic tile size, the shared cap and the denoiser on the GPU are untried.
- Anything in the app: mode switches, undo, device loss and two views in path mode.
- Discrete GPUs, 4K denoising, and scenes near `SIZE_LIMIT`.
- Suns of 45° and below the horizon at image level, and Sobol correlation across resets.
