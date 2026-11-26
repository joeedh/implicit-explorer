# Plan 0008: Automatic differentiation in the graphs

Status: pressure-tested (see the end). Step 1 of the order of work is done (see Step 1
results); steps 2 and 3 aren't started.

## Goal

Let the codegen compute exact gradients of graph values with respect to the shaded point,
by forward-mode automatic differentiation (dual numbers). The first user-visible result is
bump mapping in materials. Exact normals for the shape itself come after a spike that
decides whether they're affordable.

## What autodiff buys here, and what it doesn't

- **Bump mapping needs it.** A bumped normal needs the gradient of a height value (usually
  noise) at the shading point. The shader graph has no way to get one today: it's one
  function evaluated once, with no second evaluation at nearby points.
- **Shape normals mostly don't.** The kernels already get normals from four tetrahedral taps
  of `sdf_root` (`preview.ts:130`, `path.ts:228`).
  - The taps are spaced by the pixel's cone (`ε = cone · t`), which filters normals of fine
    detail at a distance. An exact gradient would alias there instead.
  - A dual `sdf_root` is a second call site in the trace loop, and WGSL compilers inline
    every call. That's a second, larger copy of the whole shape in the module. Compile time
    grows faster than linearly with size (plan 0002: 1000 units take 2.6 s, 4000 take
    31 s), and shape size is already the limiting resource.
  - So shape normals are a spike with a go/no-go measurement (Phase 3), not a commitment.
- **Not a Lipschitz bound.** A gradient at a point says nothing about the bound over a march
  step, so autodiff can't replace Displace's Steepness or an Expression's Lipschitz value.

## Design decisions

- **Forward mode, with respect to world position `P` only.** Every graph value is a function
  of the point and of constant parameters, so three directional derivatives cover
  everything. Reverse mode would need a tape, which WGSL can't hold cheaply.
- **Derivatives only where asked for.** Nodes that need a gradient (Bump, Gradient) name the
  inputs in a static `gradientInputs` list. The codegen emits those subtrees in dual mode.
  Scenes without such a node compile to the same material and shape code as today.
- **Hand-written dual emitters per node, automatic for expressions.** Nodes write raw WGSL
  strings, so the codegen can't transform them. Each node gets an `emitDual` next to `emit`.
  The expression language has an AST, so it differentiates automatically, with one rule per
  built-in.
- **No second derivatives.** A Bump or Gradient node inside another one's height subtree
  contributes a zero gradient, with a warning.

## Dual types (WGSL)

- One struct per size:
  - `D1 { v: f32, d: vec3f }`
  - `D2 { v: vec2f, d: mat3x2f }`, `D3 { v: vec3f, d: mat3x3f }`, `D4 { v: vec4f, d: mat3x4f }`
  - In every one, `d[k]` is `∂v/∂P_k`, so a column per axis of `P`.
- The structs and helpers (`d1_add`, `d3_length`…) are added through `ctx.helper`, only when
  something uses them. They are not added to `helperPrelude`, which goes into every module.
  So scenes without dual code don't change.
- Swizzles, unary minus and `vecN(…)` built from mixed pieces are emitted inline on a temp
  (`D2(t.v.xz, mat3x2f(t.d[0].xz, t.d[1].xz, t.d[2].xz))`), not as one helper per pattern.
- `dN_const(x)` lifts a value with a zero derivative. Parameters, unlinked defaults and
  group boundary defaults are all lifted.
- `select` on matrices isn't legal WGSL, so dual `select` works column by column. A `vecNb`
  condition applies directly to each `vecN` column.
- Wire types map to `float → D1`, `vec3`/`color → D3`. `sdf` and `surface` have no dual in
  Phase 1, and asking for one is an error with a zero fallback.
- Coercions get dual forms next to `COERCIONS` in `sockets.ts`: splat `D1 → D3` splats
  both the value and each column.

## Codegen changes (`src/graph/codegen/`)

- **`AppNode.emitDual(ctx: DualContext): EmitOutputs`.** The base implementation reports
  "can't be differentiated" and returns lifted zero-derivative values.
- **`DualContext`** extends `EmitContext`:
  - `input(name)` returns the input's dual WGSL.
  - `value(name)` returns the plain value. That's for inputs a node treats as constant, such
    as the noise octave count.
  - `lift(expr, wireType)` wraps a plain value.
  - `linked(name)` is the same test `emit` uses.
- **`EmitContext.gradient(name)`** returns WGSL for the gradient of input `name`, a vec3f for
  a float input. It wraps the result in a finiteness scrub (`d_finite`, a bit-pattern test
  like `finite3`; `x != x` can be optimised away). The scrub turns NaN or inf into 0. That
  catches the product rule's `inf · 0` and any singularity that's still unguarded.
- **Dual first, then value from it.** A pre-pass collects the nodes reachable from any
  `gradientInputs`, and the material scope emits those in dual mode first. After that, a
  value request for such a node returns `.v` of its dual. So a noise that both colours and
  bumps is emitted and run once. Without this, Principled's `baseColor` input, which comes
  before the new `normal` input, would emit the noise loop twice. Compilers don't merge
  loops.
- **Per-mode state.** The memo and the `visiting` set (cycle detection) are kept per
  (node, mode).
- **Constant subtrees stay plain.** Each node has a `readsPoint(ctx)` hook, default false, and
  answers it with the same `ctx.linked` test its `emit` uses. A node is varying when
  `readsPoint` is true or a linked input is varying, and that's memoized. A non-varying node
  in dual mode is emitted plainly and lifted.
  - This matters at group boundaries. A Noise whose `vector` is exposed as an unconnected
    group input reads `si.Plocal`, because `noDefault` makes that boundary default
    non-editable, so `linked` is false. A central rule list would call it constant, and the
    bump would come out flat.
  - Hooks: `ShdGeometry` (`position` and `local`), `TexNoise` (`!linked("vector")`), Bump and
    Principled (`!linked("normal")`, for the value only), and Expressions that use `P` or
    `Plocal`.
- **Shader built-in variables in dual mode:**
  - `P → D3(si.P, identity)`
  - `Plocal → D3(si.Plocal, si.J)`. `si.J` is new; see Local Jacobian.
  - `N` and `V` are lifted as constants. A height that depends on the normal gets a gradient
    that ignores how the normal turns. The user guide says so.
- **Size accounting.** A dual emission counts `DUAL_COST` times what its value emission
  counts, including extra `ctx.cost()` (so dual noise counts `DUAL_COST · NOISE_COST`).
  Start at 3. It's calibrated against measured compile times, as `NOISE_COST` was.
- **`fallback()`** returns `surface_default(si.N)` only in shader scopes. It branches on
  `scope.family`.
- **File size.** `compile.ts` is 18 KB, and dual emission needs its internals (`Scope`,
  `fresh`, `param`, the memos). First move `Scope` and the shared emission state to
  `codegen/scope.ts`. Dual emission goes in `codegen/dual.ts`, its WGSL helpers in
  `codegen/dual_prelude.ts`. No file should pass 25 KB.

## Expression language (`src/graph/expr/`)

- `emitProgram` gains a dual mode. Variables map to dual WGSL, literals become
  `d1_const(xm_rt(…))`, and arithmetic becomes the `dN_*` helpers with dual widening, for
  sizes 1 to 4.
- Comparisons and boolean operators work on `.v` and produce plain bools.
- Each built-in in `BUILTINS` gets an `emitDual`, in a new `expr/dual.ts`. The rule is to
  differentiate exactly the WGSL the value mode emits:
  - **Guarded values.** `sqrt(max(x, 0))`, `log(max(x, 1e-30))`, `pow(abs(x), y)`, the
    clamped `asin` and `acos`, `xm_normalize`, `xm_mod` and `xm_smoothstep`. Each derivative
    guards the same edge the value does, and is capped rather than infinite near a
    singularity (`sqrt` and `pow` at 0, `asin` at ±1).
  - **Unguarded values with singular derivatives.** These need their own guards:
    - `length` and `distance` at 0, where `v/|v|` is 0/0: the gradient is 0.
    - `atan2` at the origin: divide by `max(x² + y², 1e-30)`.
    - Quotients use `(a′ − q·b′) / b`, not `(a′b − ab′) / b²`, which underflows when `b` is
      1e-30.
  - **Kinks** (`abs`, `min`, `max`, `clamp`, `step`, `sign`, `floor`, `fract`) take the
    derivative of the branch the value takes.
  - **No NaN.** The scrub in `gradient()` is the backstop. `tools/dual_check.mjs` checks the
    rules themselves, without the scrub.
- Shape calls `s(q)` only exist in the implicit family, which has no dual mode in Phase 1.

## Node coverage in Phase 1

Every node of the shader family and of both families defines its own `emitDual`, unless it
has no float, vector or color output. A test walks the node registry and checks for an own
property, since an inherited base method would pass trivially. Exempt: `ShdPrincipled`,
`ShdEmission`, `ShdMixSurface`, `ShdOutput` and `MissingNode` (which keeps the base error
and zero).

- **Both families:**
  - `MathValue`: lift.
  - `MathOp`: each op. Divide uses the quotient form above.
  - `VecCompose`, `VecSplit` (several outputs, each a dual).
- **Shader family:**
  - `ShdExpr`: through the expression language. `ImpExpr` is implicit-only and waits for
    Phase 3.
  - `ShdGeometry`: `position` and `local` as above; `normal` and `view` as constants.
  - `ShdColor`: lift.
  - `TexNoise`: an analytic gradient. The quintic fade and each corner's dot product have
    closed-form derivatives, carried through the octave loop as a second accumulator.
    `detail`, `roughness` and `lacunarity` are treated as constants, with a warning when one
    of them is varying. `scale` and `vector` are differentiated.
  - `ShdBump` and `ShdGradient` (new) lift their value with a zero derivative and warn.

## Local Jacobian (`si.J`)

- Noise reads `Plocal` by default. Its gradient with respect to world `P` needs
  `J = ∂Plocal/∂P`, which depends on every transform, twist and bend between the root and
  the Set Material node.
- **Source: the four normal taps the kernels already take.** Each tap returns `h.plocal`.
  The tetrahedron corners `t_i` (`common.ts:30`) satisfy `Σ t_i = 0` and
  `Σ t_i t_iᵀ = 4I`, so

  `plocal(P + ε t_i) ≈ plocal(P) + ε J t_i`, and so `J[k] ≈ (1 / 4ε) Σ_i t_i[k] · plocal_i`.

  ε is `neps` in the preview and `spacing` in the path tracer. The hit's own `plocal` is
  taken at the same `P`. That's 9 extra accumulators in the normal phase, and no extra
  evaluations.
- **Seams.** `plocal` jumps where the nearest operand changes: between materials, at a smooth
  union's midpoint, and at the edges of Repeat cells. A Repeat edge moves `plocal` by a whole
  spacing with the same `mat`, so a repeated floor would get a tangent normal along every
  edge. Two checks, and `J = 0` if either fails, which drops the bump on that pixel rather
  than drawing garbage:
  - any tap's `mat` differs from the hit's
  - continuity: some `|plocal_i − plocal − ε J t_i|` exceeds `c·ε·(1 + ‖J‖)`, with `c`
    tuned on the samples, starting at 1
- **Known leftover.** Two Set Material nodes with the same id, each before its own transform,
  can still give an undetected seam when the continuity test is too loose. Check it on the
  sample scene.
- **Only when used.** `prelude(scaled, localJacobian = false)` emits
  `const LOCAL_JACOBIAN: bool`, true when any material's dual code reads `Plocal`. It lives
  in the prelude, so `tools/path_check`, which builds modules from `prelude()` plus the
  kernels, still compiles. The kernels wrap the accumulation in `if (LOCAL_JACOBIAN)`.
  Whether the backends then drop the registers is measured; see Risks.
- `ShadeInput` gains `J: mat3x3f`. Phase 3 can replace the estimate with the exact one.

## Shading normal

- `Surface` gains `normal: vec3f`. `surface_default()` becomes `surface_default(N)`. Every
  call site in `compile.ts` has `si` in scope. `surface_mix` mixes the normals and normalizes.
- `ShdPrincipled` gains a `normal` input (vector, `noDefault`; unlinked, it's `si.N`). It
  sanitizes whatever is linked:
  - safe normalize
  - `si.N` when the vector is zero or non-finite
  - flipped into `si.N`'s hemisphere

  `ShdEmission` passes `si.N` through.
- **Kernels** (`preview.ts` `shade()`, `path.ts` after `eval_material`):
  - The BSDF frame is `onb(Ns)` with the shading normal. Ray offsets (`leave`, `sorigin`) and
    the shadow and AO origins keep the geometric `N`.
  - `Ns = face_viewer(Ns, V)`, the same rule the geometric normal gets.
  - In the path tracer, a sampled direction below the geometric surface ends the path. Sun
    light below it counts as zero. Without this, bumps leak light through the surface.
  - `finite_surface` (`path.ts:93`) also checks `normal`. The preview gets the same check and
    falls back to `N`.
  - The preview's ambient hemisphere term uses `Ns`, so bumps show in ambient light.
  - **The denoiser's guide normal stays geometric.** Its edge weight is
    `pow(dot(n, n_j), 64)` (`denoise.ts:145`), so at a dot of 0.95 the weight is 0.04. A
    bumped guide would stop it smoothing bumped surfaces at all. Trying `Ns` there is a later
    experiment.
- **Debug view.** The preview evaluates the material once after the loop, before the debug
  `switch`. The Normals view then shows `Ns` without a second inlined copy of every material.
  Albedo uses the same evaluation.

## New nodes

- **`ShdBump`** ("Bump"):
  - inputs: `height` (float, default 0), `distance` (float, default 0.05, world units per unit
    of height), `strength` (0 to 1, default 1), `normal` (vector, `noDefault`; unlinked, it's
    `si.N`; sanitized like Principled's)
  - prop: `invert` (bool)
  - output: `normal`
  - `gradientInputs = ["height"]`
  - `g = distance · gradient(height)`, negated when inverted, `gt = g − (g·N) N`,
    `Nb = normalize(N − gt)`, out = `normalize(mix(N, Nb, strength))`, with the safe
    normalize. Since `Nb·N > 0`, the output stays in N's hemisphere.
- **`ShdGradient`** ("Gradient"): input `value` (float), output `gradient` (vec3, world
  space), with `gradientInputs = ["value"]`. For effects driven by slope.
- Both get tooltips on every socket and prop. Regenerate `docs/node-reference.md`, update
  `docs/user-guide.md`, and regenerate `tests/golden/schema.txt` (an intentional change: two
  new struct names).

## Tools outside the codegen

These build `Surface` or `ShadeInput` by hand and must follow the struct changes:

- `tools/path_check/scenes.mjs` and `checks.mjs`: `surface_default()` and 5-field `Surface(…)`
- `tools/validate_wgsl.mjs:48`: a 4-field `ShadeInput`

## Phase 3: exact shape normals (spike, go/no-go)

- `emitDual` for the implicit family, including `ImpExpr` with `s(q)`. It needs:
  - a dual `SdfHit` (`d: D1`, `plocal: D3`, `mat`, `near`)
  - dual forms of the prelude combinators (`sdf_smin`, `sdf_warp`…)
  - dual `sdfAt` scopes
- The kernels' normal phase calls `sdf_root_dual(P)` once instead of making four taps. That
  gives the exact normal and the exact `J`, and removes the seam heuristics.
- **Go** only if, on the samples (`tools/smoke_samples.mjs`), compile time grows by at most
  1.5× and frame time doesn't get worse. Otherwise offer it as an opt-in render setting
  for small scenes, or drop it.
- The alternative that avoids the second call site in the loop is a separate normal pass
  over hit points (wavefront). That's a renderer restructure and outside this plan.

## Testing

- **Headless (Vitest):**
  - dual WGSL goldens in `tests/golden/wgsl/` for an expression with every built-in, for
    noise, and for a bumped material
  - no dual on a scene without Bump or Gradient: every existing golden's `sdf_root`,
    `s_*` and `material_*` bodies are unchanged, and no `D1`–`D4` or `d*_` helper appears.
    The test compares bodies, not whole modules, because the prelude's `Surface` and
    `ShadeInput` change in every golden.
  - the varying pre-pass, including Noise inside a group with its `vector` exposed and
    unconnected, which must come out varying
  - a node feeding both a value input and a gradient input is emitted once, in dual mode
  - registry coverage: every non-exempt shader-family and both-family node defines its own
    `emitDual`
  - `gradient()` of an unlinked input or a constant subtree is a lifted zero, with no dual
    helpers in the module
  - `DUAL_COST` counts toward the material limit, multiplying `NOISE_COST`
  - old files (`tests/fixtures/`) load, and Principled gets its new `normal` input at its
    default (path.ux adds missing sockets on load)
- **On the GPU, `tools/dual_check.mjs`** (new, like `noise_check.mjs`): for every built-in
  and every dual-capable node, at random points away from kinks, compare `d` against central
  differences of the value-mode WGSL, without the scrub. Assert that no derivative is NaN or
  infinite at hazard inputs: 0 for `length` and `atan2`, ±1 for `asin`, negative `sqrt`,
  a zero divisor, `exp` overflow.
- **`tools/validate_wgsl.mjs`** on the new goldens. **`tools/path_check.mjs`** after the
  kernel changes.
- **Visual:** a new sample, bumped noise on a twisted, non-uniformly scaled shape, plus a
  bumped Repeat floor for the seam check. Compare the analytic bump normal against a
  reference: finite differences of height over the four tap plocals, a debug-only path.

## Order of work

1. Split `Scope` out of `compile.ts`. Then the dual types, `DualContext`, `gradient()` with
   its scrub, the varying pre-pass, dual-first memoization, expression AD, the common nodes
   and `dual_check.mjs`. Nothing is visible to users yet.
2. Noise's dual, `Surface.normal`, `si.J` with its seam checks, the kernel shading-normal
   handling, the single material evaluation in the preview, Bump, Gradient, Principled's
   normal input, the tool updates, docs and samples.
3. The Phase 3 spike, decided by measurement.

## Risks

- **Compile time of dual noise.** It's the main thing users will bump, and the noise loop is
  already 15 units. Measure before fixing `DUAL_COST`.
- **The cost of `J` in the path tracer.** Nine more live values in the trace loop could cost
  occupancy. It isn't known whether Tint and the backends drop them under a false const.
  Measure a bumped and an unbumped scene before and after.
- **Seam artifacts** from `J` estimated by finite differences, where the continuity check is
  too loose or too strict.
- **Shading normals** that differ a lot from the geometric normal always break energy
  conservation somewhat. The path-ending rule trades light leaks for slight darkening.

## Pressure test (2026-11-26)

A fresh agent read the draft and the code, and tried to falsify the draft's claims. It used
no GPU.

### Survived

- **One module.** The scene and the kernel are one WGSL module (`scene.ts:168`), so a
  module-level const is visible to the kernel.
- **The Jacobian estimate.** The tetrahedral identities hold for `tet()`. The column
  convention matches, and the hit's `plocal` is taken at `P`.
- **`mat3xN` and `select`.** Columns are `vecN`, and `select` on matrices is illegal, so
  working column by column is required.
- **Old files.** path.ux creates any socket the definition has and a file lacks, so old files
  get Principled's new input.
- **What has no dual.** `s(q)` is implicit-only, and surface outputs can't coerce to numbers,
  so their `emitDual` is unreachable.
- **Every `surface_default` call site in `compile.ts` has `si` in scope.**
- **The compile-time figures quoted from plan 0002 are correct.**

### Broke, and how the plan changed

| Problem | Change |
|---|---|
| "Existing goldens unchanged" can't hold: every golden includes the prelude's `Surface`. | Compare scope bodies. Dual structs go through `ctx.helper`, not `helperPrelude`. |
| A central varying-rule list calls an exposed, unconnected Noise `vector` constant, which gives a flat bump. | `readsPoint(ctx)` per node, through the same `linked` test as `emit`. |
| The compiler won't merge the value and dual noise loops, so noise runs twice. | Dual first, with value requests reading `.v`. `DUAL_COST` multiplies `ctx.cost`. |
| Guarding the same edges as the value isn't enough: `length` at 0, `atan2` at 0, Divide's `b²` underflow, `inf · 0`. | Explicit guards, the quotient form, and a finiteness scrub in `gradient()`. |
| The Normals debug view can't show `Ns` without a second copy of every material in the preview. | One material evaluation after the loop. |
| A registry test passes on the inherited method, and lacked exemptions. `ImpExpr` isn't both-family. | Own-property check, exemption list, `ImpExpr` moved to Phase 3. |

### Gaps the draft missed, now added

- **Hand-written WGSL in `tools/path_check` and `validate_wgsl.mjs`** breaks with the struct
  changes. `LOCAL_JACOBIAN` moves into `prelude()` so path_check still compiles.
- **`finite_surface` and the preview** check the normal.
- **Principled's linked `normal`** is sanitized.
- **The facing rule** reuses `face_viewer`.
- **Repeat seams** go undetected by the `mat` check, so there's a continuity check.
- **The denoiser keeps the geometric guide normal,** because of its `pow(·, 64)` weight.
- **The preview's ambient term** uses `Ns`.
- **`schema.txt`** is regenerated.
- **Inline dual swizzles,** and dual helpers for sizes 2 and 4.
- **Memo and cycle state** are kept per mode.
- **`compile.ts`** is split first.

### Still unverified (needs the GPU)

- whether a false `LOCAL_JACOBIAN` frees the registers
- the compile time of dual noise, which sets `DUAL_COST`
- how visible the seams are
- the Phase 3 numbers

## Step 1 results (2026-11-26)

### Done and verified

- **Code.**
  - `Scope` and `fallback` moved to `codegen/scope.ts`.
  - The dual mode is in `codegen/dual.ts`, and its WGSL helpers in `codegen/dual_prelude.ts`.
  - The expression language's dual mode is `expr/dual.ts`.
  - `AppNode` gained `gradientInputs`, `readsPoint` and `emitDual`. `EmitContext` gained
    `gradient`, and there's the new `DualContext`.
- **Nodes.**
  - Duals for `MathOp`, `VecCompose`, `VecSplit`, `ShdGeometry` and `ShdExpr`.
  - `readsPoint` on `ShdGeometry`, `ImpPosition` and the Expression nodes.
- **Headless tests** (`tests/dual.test.ts`):
  - a scene without gradients gets no dual code. All existing goldens are byte-identical.
  - unlinked and constant inputs give a zero gradient with no dual code
  - a shared node is emitted once
  - goldens of every expression built-in (`dual_expr.wgsl`) and of math on the position
    (`dual_math.wgsl`)
  - the exposed, unconnected group input
  - size accounting
  - registry coverage
- **GPU.**
  - `tools/validate_wgsl.mjs` compiles both new goldens.
  - `tools/dual_check.mjs` passes for all 146 helper and size pairs. At least 92% of the
    random points for each one were smooth enough to check.

### What dual_check found

- **A real bug in the smoothstep rule.** With a tiny edge gap and a far `x`, `tr` was infinite
  where the factor `k` was 0, which gives NaN. The partials now use the clamped `t`.
- **div, divsafe and pow** have true derivatives beyond f32 at a divisor or base of 1e-30. The
  hazard check exempts them, and the `d_finite3` scrub in `gradient()` covers them in scenes.
- **The check's own kink test was too weak.** Central differences that agree at two step sizes
  still miss a V-shaped kink (`abs`, `max`), and they average over dense jumps (`mod` with a
  small divisor). It now also requires the forward and backward slopes to agree, and keeps
  `mod`'s divisor away from 0.

### Changes from the plan

- **Noise is deferred to step 2.** `TexNoise.readsPoint` and its dual wait for the noise
  work in plan 0009, which is changing `texture.ts` and `noise_wgsl.ts` in parallel. The
  coverage test lists it as the one known gap.
- **`Plocal` is a placeholder.** Its dual uses the identity Jacobian, marked `CLAUDENOTE`,
  until step 2 adds `si.J`.
- **Gradient-taking nodes are exempt from the coverage test.** They have no second
  derivatives, so they keep the base behaviour: a zero gradient and a warning.
- **The test's group case uses a test-only node.** It reads `Plocal` when its vector is
  unlinked, like Noise, because Noise isn't wired yet.
- **`DUAL_COST` is still the first guess (3), marked `CLAUDENOTE`.** One data point: the
  `dual_expr` golden, about 60 operations, compiles in 97 ms against 9 ms for the plain
  `expr` golden. That's only indicative, since the two scripts differ.
