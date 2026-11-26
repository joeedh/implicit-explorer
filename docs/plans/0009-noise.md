# Plan 0009: Noise in both graphs, with Lipschitz bounds

Status: pressure-tested and revised (see the last section). Not yet implemented.

## Goal

A set of noise nodes that both graphs share. In the shape graph a noise drives Displace,
warps a point, or adds detail, and the march stays safe without the user typing a Steepness.
A node whose slope can't be usefully bounded is shading only.

Decided with the user (2026-11-26):
- **The codegen tracks a slope bound with each value** of the shape graph. Noise nodes report
  theirs, Math nodes combine them, and Displace uses the tracked bound when there is one. The
  manual Steepness is the fallback.
- **Every kind is in:** gradient (Perlin), simplex, value, Worley, wavelet, Gabor and sparse
  convolution, ridged and turbulent octaves, domain warping, eroded (derivative-damped) fBm,
  and SDF fBm. Wavelet noise brings a GPU buffer for its tile.

## What is there now

- `TexNoise` (shader family only) has two kinds, gradient and value. It sums `detail`
  octaves, normalized by the sum of the amplitudes, and returns `0.5 + 0.5·C·sum/total`
  clamped to 0..1, with a contrast `C` per kind. The WGSL is in `nodes/shader/noise_wgsl.ts`
  and costs `NOISE_COST = 15` emissions.
- Its gradients are `noise_signed(pcg3d)`, uniform in the cube [-1, 1]³, not unit vectors.
- In the shape graph, floats carry no bound. `ImpDisplace` divides by `1 + Steepness`, set by
  hand. `ImpExpr`'s "Distance scale" is the same, for a whole script.
- Many shape inputs are linkable floats that their node assumes are constant: Twist and Bend's
  angle, Transform's translate, the primitives' sizes and radii, Plane's normal and offset,
  the combine operators' blend. A varying value there breaks the node's Lipschitz bound
  today, with no warning.
- path.ux's `Node.loadSTRUCT` keeps a saved node's own prop objects, so an enum prop keeps the
  items and descriptions it was saved with. A new enum item never reaches an old file's node.
- Plan 0008 (automatic differentiation, in progress on branch `autodiff`, in the sibling
  worktree `implicit-explorer-autodiff`) changes `codegen/context.ts` and `compile.ts` first,
  and `TexNoise` and `noise_wgsl.ts` in its step 2. After it, every shader-family and
  both-family node defines its own `emitDual`.

## Bounds

A **slope bound** `L` of a value `v(p)` is a number with `|v(a) − v(b)| ≤ L·|a − b|`, where `p`
is the point of the scope the value is computed in. For a vector, the norm is Euclidean. A
**magnitude bound** `M` has `|v| ≤ M`; products and Displace use it.

- Both are WGSL `f32` expressions built **only from parameters and constants, never from
  per-point values.** Displace divides by `1 + L`, and dividing by a factor that varies over
  space would break the result.
- When every term is a constant or an unlinked parameter, the codegen folds the expression on
  the CPU into one packed parameter (`ctx.packed`), so the GPU doesn't recompute it per step.
- "Unknown" is a bound too. Displace then falls back to Steepness, with a warning naming the
  unbounded input.
- The space is the scope's `p`. That holds across Transform, Repeat, Twist, Bend, `sdfAt`
  scopes and group instances, because the codegen emits each node again in every scope with
  that scope's `p`, and a group boundary's default is a parameter with `L = 0`.

### Sources

| Value | `L` | `M` |
|---|---|---|
| Unlinked input, parameter, constant | 0 | its abs value |
| `ImpPosition` (the point) | 1 | unknown |
| Noise node | see Noise bounds | the output range, 1 |
| A node that doesn't report one | unknown | unknown |

### Rules

| Operation | `L` | `M` |
|---|---|---|
| Add, Subtract | `La + Lb` | `Ma + Mb` |
| Multiply | `Ma·Lb + Mb·La` (with a constant side, `|c|·L`) | `Ma·Mb` |
| Divide by a constant | `L / max(|c|, 1e-30)`, the same guard as the WGSL | `M / max(|c|, 1e-30)` |
| Divide by a varying value, Power, Modulo | unknown | unknown |
| Min, Max | `max(La, Lb)` | `max(Ma, Mb)` |
| Combine XYZ | `sqrt(Lx² + Ly² + Lz²)` | likewise |
| Separate XYZ | the vector's `L` per component | the vector's `M` |
| Coercion float → vec3 (splat) | `√3 · L` | `√3 · M` |
| Clamp, abs | unchanged | at most the clamp's range |
| Expression | per built-in (Phase 2b) | likewise |

### Uses

- **Displace** with a known `L`, and with `M` known too:

  - `f = d + a`, `g = f / (1 + L)`
  - outside (`f ≥ 0`): `max(g, d − M)`; inside: `min(g, d + M)`
  - `near` stays `d.near + a`

  Both pieces are lower bounds of the distance to `f`'s zero set when `d` is 1-Lipschitz: a
  point `y` on it has `d(y) = −a(y)`, so `|x − y| ≥ d(x) − M`. Far from the surface the march
  then takes full steps, and only the band within `M` pays for `1 + L`. With `L` known but `M`
  not, it's `g` alone. With `L` unknown, `(d + a)/(1 + Steepness)` as now, and a warning.
- **Every other shape-graph node** declares which of its float or vector inputs it can take
  varying (`static varyingInputs`, empty by default). A linked input outside that list with an
  `L` that isn't 0 gets a warning saying the shape may render with holes. That covers Twist
  and Bend's angle, the primitives' sizes, Transform, Plane and the blends.
- **Expression (sdf output):** unchanged. Its "Distance scale" covers the whole script.
- **Old files:** Displace's result is always safe. A file with a hand-tuned Steepness may
  render slower once a tracked bound is looser than the hand-set value, notably after Phase
  2b, where the product rule gives 2 for `sin x · sin y`, whose true bound is √2. The user
  guide says so.

## Noise functions

They live in `src/graph/nodes/noise/`, one file per family of kinds, each holding its WGSL.

- **Each kind has two WGSL functions:** `noise_<kind>(…) -> f32`, the value, and
  `noise_<kind>_grad(…) -> NoiseSample { v: f32, g: vec3f }`, for 0008's dual emitters and
  for eroded fBm. The value function of gradient and value noise keeps its present text, so
  old files compile to the same WGSL, and the shape graph doesn't carry unused gradient
  accumulators.
- **Gradient (Perlin)** and **value:** as now.
- **Simplex:** 3D simplex with the `(0.5 − r²)⁴` kernel. With 0.6, a lattice vertex outside
  the four corners can sit at `r² ≈ 0.5004`, inside the kernel, so leaving it out makes a jump.
  Unit gradients from the 12 cube edge directions.
- **Worley (Cells):** F1, F2 and F2 − F1 over the 3×3×3 neighbouring cells. Each feature point
  stays within `0.5 ± j` of its cell's centre, with `j ≤ 0.24`. Above 0.25 the search misses
  both F1 and F2 near a cell corner (found by `noise_bounds.mjs`; see Results). The Randomness
  setting maps 0..1 to `j` = 0..0.24. The cell value output (a random number per
  cell) is discontinuous: its `L` is unknown.
- **Wavelet:** Cook and DeRose's band-limited noise, a 32³ tile evaluated with a quadratic
  B-spline. The tile is a storage buffer.
- **Gabor:** sparse Gabor convolution with a fixed number of impulses per cell, a frequency, a
  direction and a bandwidth. The Gaussian is multiplied by the window `(1 − r²/R²)³` with `R` at
  most one cell, so the 27 cells cover it and the truncation leaves no step. **Shading only:**
  its slope bound is finite but 30 to 50 times the measured slope, which would make Displace
  march that much slower.
- **Sparse convolution:** the same impulses with a smooth compact kernel and no carrier wave.
  **Shading only,** for the same reason.

### Output mapping

Every kind and style maps to 0..1 as `0.5 + 0.5·C·raw`, or `C·raw` for raw values that are
never negative (ridged, turbulence, Worley distances), clamped. `C` is per kind and style,
chosen with `noise_check.mjs` so most samples use the range, as for the present two kinds.
`C` and the 0.5 enter the bound.

### Octave styles

Gradient, simplex, value and wavelet noise sum octaves in a style:

- **fBm:** `Σ aᵢ nᵢ`
- **Ridged:** `Σ aᵢ (1 − |nᵢ|)`
- **Turbulence:** `Σ aᵢ |nᵢ|`

`aᵢ = gainⁱ`, `fᵢ = lacunarityⁱ`, `A = Σ aᵢ`, with the same clamps and the same integer octave
count as the WGSL. The bound, as a loop over the octaves (the geometric closed form breaks at
`gain · lacunarity = 1`):

`L = k · C · |Scale| · L₀ · (Σ aᵢ fᵢ) / A`, with `k = 0.5` for fBm and 1 for the others

This is valid **only when Scale, Detail, Roughness and Lacunarity have `L = 0`.** A varying
Scale adds a `p · ∇Scale` term, and Position has no `M`. A varying Detail is truncated to an
integer, which makes the noise jump. Otherwise `L` is unknown.

- **Eroded fBm** damps each octave by `1 / (1 + k·|Σ gⱼ|²)`, using the gradients of the
  octaves before it. A bound would need the second derivatives and is far too loose. **Shading
  only.**
- **Warp** outputs `p' = V + B · w(Scale_w · V)`, with `V` the vector input (the point when
  unlinked) and `w` three decorrelated gradient noises, each centred on 0. Its bound is
  `L_V · (1 + B · √3 · L_n · Scale_w)`, where `L_n` is one channel's bound. A noise of the warped
  point inherits it.

### Base bounds `L₀`

- **Lattice noises:** `tools/noise_bounds.mjs`, on the CPU.
  - At a point `x` in a cell, the gradient is `Σᵢ Aᵢ(x) cᵢ`, linear in the corner data `cᵢ` (a
    gradient vector or a value). Over every hash outcome, its largest norm is
    `max over unit u of Σᵢ ‖uᵀ Aᵢ(x)‖_dual`, the exact worst case. The looser
    `sqrt(Σⱼ (Σᵢ |Aⱼᵢ|)²)` gives 8.0 for gradient noise, where the exact value is 4.6 and random
    samples reach 2.4.
  - The tool maximizes over a dense grid of `x` and `u`, plus a margin from the grid spacing
    and a bound on the coefficients' derivatives.
  - It also runs adversarial searches for continuity: Worley's 27-cell search, simplex's
    kernel, and Rock Detail's corner search. 256k random samples on the GPU can find a rare
    jump but can't show there is none.
  - The constants go into the WGSL modules, with a comment naming the tool.
- **Worley:** F1 and F2 are 1-Lipschitz in noise space, and F2 − F1 is 2, once the search is
  exact.
- **Wavelet:** a quadratic B-spline's derivative along an axis is at most the largest
  difference of neighbouring coefficients along that axis. The bound is
  `sqrt(Σ over axes of max |Δ_axis c|²)`, including the tile's wrap-around differences.
- **The GPU check:** `tools/noise_check.mjs` samples each kind's analytic gradient `g` against
  central differences of its value, and fails if they differ. It fails when a sampled slope
  exceeds the bound, and when the largest is under a third of it (a bound that loose slows
  the march for nothing).

## Nodes

| Node | Family | Settings | Outputs |
|---|---|---|---|
| Noise (`TexNoise`) | both | kind: gradient, simplex, value, wavelet; style: fBm, ridged, turbulence; vector, scale, detail, roughness, lacunarity | value |
| Cells (`TexCells`) | both | kind: F1, F2, F2 − F1; vector, scale, randomness | distance, cell value |
| Warp (`TexWarp`) | both | vector, strength, scale | vector |
| Gabor (`TexGabor`) | shader | vector, scale, frequency, direction, bandwidth, impulses | value |
| Sparse Convolution (`TexSparse`) | shader | vector, scale, impulses, radius | value |
| Eroded Noise (`TexEroded`) | shader | vector, scale, detail, roughness, erosion | value |
| Rock Detail (`ImpRockDetail`) | implicit | shape; scale, octaves, gain, size, band | shape |

- **`TexNoise` keeps its type name and its struct** and moves to both families. A new `style`
  prop defaults to fBm. New kinds go after the old ones.
- **Old files get new prop metadata.** An `AppNode.loadSTRUCT` override copies each prop's
  items, names, descriptions and range from the definition and keeps the saved value. That
  also fixes Displace's changed tooltip on old files. A fixture test sets a new kind on an old
  node.
- **Unlinked `vector`:** `si.Plocal` in the shader graph (as now), `p` in the shape graph. The
  node branches on `ctx.family`, and keeps 0008's `readsPoint` hook.
- **Rock Detail** is Quilez's SDF fBm:
  - Each octave places a sphere on each lattice vertex of an unjittered grid, with a random
    radius of at most 0.5 of a cell. Its eight-corner search is exact only then: jitter of 0.1
    already leaves jumps of 0.04 across cell faces, and a radius of 0.6 leaves 0.009.
  - The spheres are clipped to a band around the shape by a smooth intersection, and smoothly
    unioned with it. The polynomial smooth min is 1-Lipschitz, since its gradient is
    `h∇a + (1 − h)∇b`.
  - Then the point is mapped by a matrix that is exactly lacunarity times an orthonormal
    rotation, and the distance is divided by the lacunarity.
  - `near` is the result's `d`, since nothing scales the distance down.
  - `tools/lipschitz_check.mjs` checks it like any other shape node.
- Every socket and prop gets a tooltip. Each kind has its own measured compile cost.
- The new both-family nodes need `emitDual` under 0008. Cells' cell value has a zero
  derivative.

## Wavelet tile

- 32³ `f32` (128 KiB), from a seeded CPU generator in a module that the tools load too
  (through `tools/kernels_bundle.mjs`), so they evaluate the same tile.
- **Always bound,** in `GpuResources`, so it's rebuilt after a device loss. 128 KiB is too
  little to be worth binding only when used.
- A `WAVELET_DECL` next to `PARAMS_DECL`, at group 0, binding 8, which no tool uses. The tools
  that extract `PARAMS_DECL` extract it too, and `GpuResources.paramsLayout` and
  `tools/path_check/gpu.mjs` add the entry. `tests/sim/fake_gpu.ts` reads `entries[0]` and is
  checked.

## Order of work

1. **Phase 1, now (no changes to `context.ts` or `compile.ts`):**
   - `nodes/noise/`, with every kind's value and gradient WGSL
   - `noise_bounds.mjs`, the base bounds and the continuity searches
   - the nodes, with the prop-metadata load hook; Displace keeps its manual Steepness
   - Rock Detail and its Lipschitz scenes
   - the wavelet tile and its binding
   - `noise_check.mjs` for every kind, goldens, docs, the node reference, the schema golden,
     samples rebuilt, and CLAUDE.md's pointers
2. **Phase 2, after 0008's step 1 is on master:**
   - bounds in the codegen: `L` and `M` per output, the rules, folding, Displace, the
     `varyingInputs` warnings
   - Phase 2b: rules for the expression built-ins
3. **Phase 3:** a sample scene of each family of kinds, and timings, both of compiling and of
   rendering. Noise in the shape graph runs on every march step, on the four normal taps, and
   up to eight times per step inside Repeat with neighbours.

## Testing

- **Headless:**
  - WGSL goldens for each kind and style
  - old `TexNoise` files (`tests/fixtures/materials.implicit`) compile to the same WGSL, and
    can be set to a new kind
  - the bound rules as a table; Displace with known `L` and `M`, known `L` only, and unknown;
    the warnings
  - folding: unlinked inputs give one packed parameter
  - tooltips on every new socket and prop
- **CPU:** `noise_bounds.mjs`, whose adversarial searches find no jump.
- **On the GPU:**
  - `noise_check.mjs`: range, continuity across lattice planes, finite results, `g` against
    central differences, and the bound ratio for each kind
  - `lipschitz_check.mjs`: Displace of a plane by each kind and style, by a warped and a
    stacked noise, and Rock Detail
  - `validate_wgsl.mjs` on the new goldens
- **Visual:** a sample per family of kinds.

## Risks

- **Loose bounds slow the march** near the surface (outside the band within `M`, Displace takes
  full steps). The GPU check reports the ratio.
- **Compile time and run time** of Rock Detail and Worley, which loop over neighbouring cells,
  and of any noise in the shape graph.
- **Plan 0008 overlap.** Phase 2 waits for its step 1. Its step 2 rebases onto Phase 1.
- **Precision far from the origin.** The hash takes integer cells, so the lattice stays exact,
  but the fraction loses bits past about 10⁵.

## Phase 2 as built (2026-11-26)

Status: done. Phases 1, 2 and 2b are on master; Phase 3 is on branch `noise-samples`.

- **Bounds are CPU thunks, not WGSL expressions.** A bound never depends on the point, only on
  props, so the CPU can always evaluate it. Each Displace packs its `L` and `M` into one
  parameter, refreshed on every upload. That is the plan's folding, in every case, and changing a
  value never recompiles.
- **`varies`** marks a value that can change over space; a steady one has `L = 0`. A node without
  rules is steady when it doesn't read the point (`readsPoint`) and no numeric input varies, and
  unknown otherwise. So an Expression that doesn't read `p` already counts as constant.
- **`exact`** carries a float the CPU knows, so Divide by a constant and the noise settings
  use its value. It is computed in f32, as the GPU does, and only through the operations WGSL
  rounds correctly: add, subtract, multiply, min and max.
- **Displace:**
  - A steady Amount gives `d + a` with no scaling. Before, Steepness 1 halved every step.
  - A known `L` replaces Steepness, which now only matters when `L` is unknown, with a warning.
- **`varyingInputs`** is a static list on each node, with `takesVarying(name)` as the test.
  Expression takes every input, since its Distance scale covers the script.
- **On the GPU:** the noise Displace scenes now measure 1.0000, where they measured 0.36 to 0.84
  with Steepness set to the same `L`. Far from the surface the `d ± M` branch takes full steps.

### Phase 2b: the expression built-ins

- `expr/bounds.ts` walks the checked program on the CPU, like the dual emitter does. Each
  built-in has a rule, and vectors use the Euclidean norm.
  - A component-wise function with derivative at most `c` has slope `c·L`.
  - Products use `Ma·Lb + Mb·La` on the unwidened sides.
  - A splat or a repeated swizzle component multiplies by √n.
- **Unknown:** what jumps or gets infinitely steep:
  - `floor`, `ceil`, `fract`, `step`, `sign`, `%`, `mod`, `sqrt`, `log`, `tan`, `pow`,
    `normalize` and `atan2`
  - a division by a changing value
  - a `select` with a changing condition
  - a shape call
  - `asin` and `acos` once `M ≥ 1`
  - `smoothstep` without constant, different edges
- Exact values carry an error bound, `err`. A GPU may fuse a multiply and an add and skip one
  rounding, so a divisor or a smoothstep gap uses the least the value can be, and the noise
  settings use the most.
- On the GPU, three Expression Displace scenes with Steepness 0 stay at or under 1.

Its pressure test, by a fresh agent with a CPU port of the WGSL and 40k point pairs per script:

- **Broke:**
  - **The magnitude of `%` and `mod`.** In f32, `a − b·floor(a/b)` leaves 0..b once `a/b` passes
    2^24: f32's `123456789 % 7` is 8. Fixed: `2·M_a + M_b`, in the Math node too.
  - **A fused multiply-add.** It changed a cancelling divisor by 2 times. Fixed with `err`.
- **Can't be fixed by rules:** a large constant added to a changing value quantizes it, so
  `p.x + 1e7 − 1e7` moves in steps of 1. The user guide warns about it.
- **Spec only:** WGSL promises sin and cos only to 2^-11, and atan to 4096 ULP. Real hardware
  does far better, and the rules assume it.
- **Survived:** every other rule, the `varies` logic, swizzles, splats, constructors, `mix` in
  each form, `clamp` with `lo > hi`, `select` with a bvec, lets, and the √3 splat of a float
  result.

### Phase 3: samples and timings

- **Samples** (`src/samples/noise_scenes.ts`):
  - **Terrain:** ridged simplex and smooth value noise, through an Expression into Displace.
  - **Rocks:** Rock Detail on boulders, and Cells' edges cracking a muddy ground.
  - **Noise patterns:** Gabor, spot, eroded, cell, wavelet and warped noise, in materials.
- **Timings:** `tools/time_samples.mjs` gives codegen, pipeline builds, and the renderer's GPU
  cost estimate per sample per megapixel. The GPU numbers drift by about 3 times between runs
  on this machine, so compare samples within one run. One run, before and after the two
  speedups below:

  | Sample | Preview ms/Mpx, before | after | Preview to the end, before | after |
  |---|---|---|---|---|
  | Blend (for scale) | 16 | 45 | 0.8 s | 0.6 s |
  | Terrain | 365 (23× Blend) | 403 (9×) | 5.9 s | 2.1 s |
  | Rocks | 598 (37×) | 383 (8×) | 10.4 s | 1.7 s |
  | Noise patterns | 19 | 56 (1.2×) | 0.6 s | 0.6 s |

  - Codegen stays under 2 ms for every sample.
  - A fresh pipeline build takes 250 to 650 ms for the noise samples, against about 100 to
    300 ms for the others. The app's disk cache hides that on a second open.
  - Noise in materials costs little: it runs once per shaded point.
  - Noise in the shape graph runs on every march step, so it costs about 8 times as much,
    even after the speedups.
- **Speedups.** Both leave the field exactly as it was.
  - **Rock Detail skips its lumps far from the shape.** When `d − band·s − 0.8661·s` clears
    the blend width, the clip gives `d − band·s` exactly. A CPU check of a million points
    found no difference.
  - **Displace evaluates its Amount only within `M·(2 + L)/L` of the surface.** Beyond that,
    `d ∓ M` is the result whatever the Amount is. The Amount goes in a function of its own
    (`EmitContext.inputFunction`), which the far branch never calls.
- **The Terrain sample was tuned too.** Squaring the ridged noise doubled its slope bound, so
  it uses the noise directly, at a lower scale.

### Pressure test of the implementation

A fresh agent tried to break the rules, the scopes, the Displace formula and the guards.

- **Broke:** "exact" values were computed in f64, but the GPU computes them in f32.
  - A Detail of 2.99999999, or `(0.7 + 0.1) · 10`, gave one octave fewer than the GPU runs. That
    put the bound up to 7 times too low.
  - A cancelling Subtract or a Power gave a Scale 2 to 6 times smaller than the GPU's.
  - A divisor that cancels to 0 in f32 had a CPU value of 5e-8.
  - **Fixed:** exact values are rounded to f32 at every step. Divide and Power no longer give
    exact values. The Detail's upper bound is nudged up by 1e-6 before truncation. Tests cover
    each case.
- **Survived:**
  - every Math, vector and coercion rule
  - the `varies` logic, the generic fallback, and group boundaries and instances
  - bounds relative to each scope's point under Transform, Repeat, Twist, Bend and `sdfAt`
  - the Displace formula, its `select` and its continuity at `f = 0`
  - the guards for NaN, Infinity and division by zero
  - the monotonicity behind `octaveGain`, and the Warp and Cells formulas
- **Noted:**
  - A bound above f32's maximum becomes Infinity on the GPU. The march then stalls, which is
    safe.
  - Cells' Cell output jumps, so no Steepness is safe for it. The fallback warning still asks
    for one.
  - At very high frequencies, f32 noise turns into steps. That adds an error of about one f32
    step to the slope, which is negligible.

## Pressure test (2026-11-26)

A fresh agent read the draft and the code, and ran numeric experiments in node.

### Survived

- Bounds in the scope's `p`, across Transform, Repeat, Twist, Bend, `sdfAt` scopes and groups.
- Displace's `(d + a)/(1 + L)` and its `near`, with `L` uniform over space.
- The combination rules, including Multiply's need for `M`.
- Worley F1, F2 and F2 − F1 bounds once the search is exact; the Gabor window's continuity;
  eroded fBm as shading only.
- Missing props get the definition's default on load, so `style` is safe.
- Moving `TexNoise` to both families is mechanical: the delegate, the menus and the compiler
  all use `familyAllows`.

### Broke, and how the plan changed

| Problem | Change |
|---|---|
| Old files keep their saved enum items, so they can't pick a new kind. | A prop-metadata load hook, and a fixture test. |
| Returning `{v, g}` everywhere changes old files' WGSL, and costs the shape graph unused work. | Separate value and `_grad` functions. |
| The fBm bound missed the 0.5, and ignored varying Scale, Detail, Roughness and Lacunarity. | `k = 0.5` for fBm; unknown unless those four have `L = 0`. |
| The base-bound formula was 1.7 times the exact worst case, and failed the plan's own check. | The exact dual-norm form. |
| Simplex with `0.6 − r²` is discontinuous. | `0.5 − r²`. |
| Worley with jitter 0.4 over 27 cells gets F2 wrong; full jitter gets F1 wrong. | Jitter at most 0.3, and an adversarial search in the tool. |
| Wavelet's bound was per axis. | The norm over the three axes, with wrap-around. |
| Gabor and sparse convolution bounds are 30 to 50 times the measured slope. | Shading only. |
| Rock Detail with jitter or a radius above half a cell jumps across cell faces. | No jitter, radius at most 0.5, an exact similarity per octave, `near` stated. |
| Warp's bound missed √3 and the input's own bound. | `L_V · (1 + B · √3 · L_n · Scale_w)`. |
| "3 times the bound is 3 times the steps near the surface": the division applies everywhere. | Displace uses `M` outside the band. |
| A tracked bound can be looser than a hand-tuned Steepness. | Said so; the user guide says so. |
| There's no shared binding header for the tools. | `WAVELET_DECL` at an unused binding, always bound, in `GpuResources`. |

### Gaps the draft missed, now added

- Every shape input assumed constant gets a warning, not only Twist and Bend.
- Coercions are in the rules; Divide's zero guard; the output mapping enters the bound.
- `TexNoise` branches on `ctx.family`.
- `noise_check` compares `g` with central differences.
- Bounds fold into one parameter; the bound loops over octaves.
- Follow-up edits: CLAUDE.md, the node reference, the schema golden, `fake_gpu.ts`, samples.
- Run-time cost in the shape graph, in Phase 3.
- `emitDual` for the new nodes under 0008.
- The CPU adversarial searches.
