# Plan 0002: Graph infrastructure, expression language and codegen (phase 3)

Status: implemented (see Phase 3 results at the end).

This plan implements phase 3 of `0001-initial-architecture.md`. It refines that plan's
Codegen and Graph infrastructure sections using what reading path.ux's graph code turned
up. Where the two plans disagree, this one wins.

## Goal

By the end of phase 3:
- both graph editors are real path.ux node editors
- the node families are kept apart
- the expression node works in both families
- a graph compiles to WGSL with live parameters, tested headlessly

The renderer that runs the WGSL is phase 4, so phase 3 checks its output by validating
the WGSL in the running app over CDP.

## What path.ux already provides

- **Flattening is built in.**
  - `Graph.sort()` expands `GroupNode`s recursively, skipping the proxy nodes, and reports
    cycles, including cycles through groups.
  - `NodeSocketBase.resolvedEdges()` follows group proxies to the real source.
  - A resolved source is either an output socket of a real node, or an *input* socket. An
    input socket is the GroupNode's own boundary socket standing in for a link that was
    never made, and its `defaultProp` is the value.
  - Zero sources is possible too: an unconnected Sdf boundary, an orphaned boundary, or a
    group output with nothing connected inside. The consumer then uses its own default,
    or an empty SDF for Sdf inputs.
- **Each group instance owns a copy of its subgraph,** with its own Node objects. Within
  one compile the compiler keys on `Node` objects, never on `node.id`.
- **Node objects are not stable across compiles.** Reconcile, snapshot undo and load all
  replace them without changing the graph's structure. So nothing long-lived may hold a
  `Node`; see Parameters.
- **The delegate sees every edit kind,** including `addBoundary` with its `socketType`.

## Node and socket base

- `src/graph/base.ts` defines `AppNode extends nodegraph.Node`:
  - `static nodeFamily()`, returning `"implicit"`, `"shader"` or `"both"`
  - `static nodeVersion` and a `getVersionSTRUCT` override
  - `emit(ctx)`, the codegen hook
- **Every node prop and every socket `defaultProp` gets a description,** which is its
  tooltip. That includes the ExprNode's dynamic sockets.
- **Sockets,** in `src/graph/sockets/`:
  - `FloatSocket`, `Vec3Socket` and `ColorSocket` are app-owned, with struct names
    `implicit.*` from their own STRUCT.
  - `SdfSocket` and `SurfaceSocket` have `useDefaultValue = false` and a dummy read-only
    prop.
  - Coercions: Float→Vec3/Color by splat, and Vec3↔Color directly.
  - Each socket class has a static `wgslType`. The codegen has its own coercion table and
    **checks every link** (resolved source type → consumer type). An illegal pair, such
    as one `createGroup` wired with an unchecked connect, gets an error on the node plus a
    fallback.
- Node type names carry a family prefix (`Imp…`, `Shd…`, `Expr…`) to stay unique in
  path.ux's global registry.

## Families

- `src/graph/families.ts` defines `FamilyDelegate`, which wraps path.ux's `ToolOpDelegate`.
  `check()` refuses:
  - `addNode` or `replaceNode` of a wrong-family type, of `MissingNode`, or of any
    non-`AppNode` type except GroupNode
  - adding a `GroupNode` whose ref's `GroupStore` family doesn't match
  - `addBoundary` with any socket type that isn't an app socket of this family. The
    Group Designer menu also lists path.ux's stock sockets; those are refused too.
  - `connect` that would create a cycle in the flattened graph
- **Menus.** `NodeGraphView.openAddMenu` can't be filtered, so the editors don't use it.
  - They build their own menus with `buildAddNodeMenu(ctx, onPick, items)` and
    `addGroupMenuTemplate`, as `NodeEditorTab` does: a header Add menu, and a Shift+A /
    right-click menu.
  - The view's own add hotkey is filtered out of the keymap.
  - The item list is the editor's family, minus `MissingNode`, plus the group refs of that
    family.
  - "Replace…" still lists every type until the path.ux hook lands, and the delegate
    refuses forbidden picks.

## Expression language (`src/graph/expr/`)

- **Pipeline:** lexer → Pratt parser → type checker (with constant folding) → WGSL
  emitter. The parts are pure functions.
- **Types:** `f32`, `vec2f`, `vec3f`, `vec4f`, `bool`, `vec2b`, `vec3b` and `vec4b`.
  Scalar→vector splat is implicit.
- **Syntax:**
  - `let name = expr;` statements, ending with a final expression
  - `//` comments
  - Number literals, which are always f32. A literal beyond the f32 range is a checker
    error.
  - `+ - * / %`, unary `-` and `!`, comparisons
  - `&&` and `||` on scalar bool only. Vector bools combine with `any`, `all` and
    `select`.
  - Swizzles from one set (`xyzw` or `rgba`, never mixed), up to 4 components; vector
    constructors; `select(f, t, cond)`
- **Built-ins** come from a fixed overload table: sin, cos, tan, asin, acos, atan, atan2,
  abs, sign, min, max, clamp, mix, step, smoothstep, length, distance, dot, cross,
  normalize, pow, sqrt, exp, log, floor, ceil, fract, mod, radians, degrees, any and all.
  - With mixed vector and scalar arguments, the emitter splats the scalars explicitly.
- **No compile-time failures from user values.** WGSL constant-folds literal expressions,
  and an out-of-range result (`1.0/0.0`, `exp(1000.0)`, `asin(2.0)`, `normalize(vec3f(0))`)
  fails the whole module.
  - Every user literal is emitted through a runtime identity (`_rt(1.0)`, a plain
    user function), so WGSL can never const-fold user expressions.
  - The checker still folds what it can, to report obviously bad constants as
    warnings.
- **No NaN at runtime from bad arguments.** The emitter uses per-type helper functions
  in a shared prelude:
  - `pow` → `pow(abs(x), y)`
  - `sqrt` → `sqrt(max(x, 0))`
  - `log` → `log(max(x, 1e-30))`
  - `asin` and `acos` clamp their argument
  - `normalize` → a safe normalize
  - `%` → floored mod, safe for a zero divisor
  - `smoothstep(e, e, x)` → a step
  - Helpers also keep the text linear: no nested inline expansions.
- **Variables:**
  - Implicit family: `p`, plus the inputs. An Sdf input `s` is callable as `s(q)`.
  - Shader family: `P`, `Plocal`, `N` and `V`, plus the inputs.
- **Errors** carry source ranges.
- **Name safety:** user identifiers are emitted as `u_<name>`.

## Expression node

- `ExprNode` (family `both`) stores:
  - `inputSpec`: an array of `{ name, type }`
  - `outputType`
  - `script`: a StringProperty, edited through `set_node_prop` undo
  - `lipschitz`: a FloatProperty, default 1
- **Sdf output.** The distance is the script's result divided by `lipschitz`. Material
  and `plocal` come from the `s(q)` call whose distance has the smallest absolute value,
  tracked in emitted temporaries. With no Sdf calls, the output carries material 0.
- **Changing the spec** goes through `ExprSetSpecOp`, a `DocumentToolOp`:
  - It validates the spec. Each name is an identifier, unique, not a built-in variable or
    function, and contains no `:`.
  - It refuses on a `structuralEditsRefused()` graph.
  - It rebuilds the sockets, keeping links by name when `coerce({ dryRun: true })` passes.
    A renamed input loses its link (documented).
  - Then it calls `api.notifyChange()`. The editors, which subscribe to document changes,
    call `syncGraph()`, so redo needs no view handle.
- **Loading:** `loadSTRUCT` clears the orphan flags of sockets in the spec.
- **UI:**
  - The node body (`createUI`) has a multi-line script textbox and an error line.
  - The node-properties side panel edits the spec: a row per input (name, type, remove), an
    add button and the output type.
- **Instance-level edits.** Script and spec can be overridden per group instance through
  `set_node_prop`. That's allowed, and the hash reads through per instance, so it works.

## Codegen (`src/graph/codegen/`)

### Front end and back end

- **The front end** runs on every frame the renderer considers. It's O(graph) and
  allocation-light. It covers:
  - flatten
  - the cycle check
  - the output-node check
  - slot binding
  - the hash
  - packing params
- **The back end** emits WGSL and builds the pipeline. It runs only when the kernel hash
  changes.
- **Why split:** this removes every stale-`Node` problem. Slots are rebound to whatever
  Node objects exist this frame, and values are read fresh.

### Output node

- Exactly one `ImpOutput` must be at the implicit graph's root level. Material graphs
  likewise need one `ShdOutput`.
- Output nodes inside group definitions are refused: the delegate refuses the add, and the
  codegen reports an error.
- With zero or several outputs, the codegen errors and falls back to an empty SDF or the
  default material.

### Hash

- It's a deterministic DFS from the output node over inputs, ordered by socket key. Only
  nodes the output reaches count, so unconnected nodes and changes to `graph.nodes` order
  don't change it.
- Per node it covers:
  - the type
  - each input's resolved source, or default
  - socket types
  - compile-time props
  - the script and spec
- Props are read through definitions; see Prop reads.
- **The kernel hash** combines the implicit hash, the sorted material id list and each
  material's hash.

### Scopes

- A scope is `fn s_<k>(p: vec3f) -> SdfHit`, and the root scope is `sdf_root`.
  - A domain node gets one scope function per Sdf input that it evaluates at a different
    point.
  - Emission is per (node, scope), as memoized `let`s.
- **Size limits.** The compiler computes the expanded size: the emissions summed over the
  inlined call tree, since compilers inline every call.
  - Compile time grows roughly quadratically, measured in NW on an Intel Xe3: 250 units →
    0.6 s, 1000 → 2.6 s, 4000 → 31 s.
  - It warns at 600 and refuses at 3000. Phase 4 calibrates these from measured ms per
    emission.
- **`SdfHit`** holds `d: f32`, `mat: u32` and `plocal: vec3f`.
  - Set Material writes `mat` and its own scope's `p`.
  - Combine nodes take the nearer child's `mat` and `plocal`; smooth ones switch at the
    blend midpoint.

### Distance correction

- Each distorting node divides its own output distance by a local bound. Every output
  stays a lower bound on the true distance, so min and max still compose.
  - The polynomial smooth min and max are monotone in each argument, so their smooth
    variants preserve lower bounds too.
  - The march also applies a global safety factor (0.9) for the smooth ops' known small
    overshoot.
- **Twist and bend:** with child distance `dc`, `u = k * (r + |dc|) / 2`, and the bound is
  `L = u + sqrt(1 + u²)`. That's the twist Jacobian's largest singular value, taken over
  the step ball, so it holds for the whole step.
- **Displace:** `d + A·g(ω p)` with `L = 1 + A·ω·Lg`, where Lg is 1 for the built-in
  noise. An expression-driven displacement uses the expression node's `lipschitz`.
- **Scale:** `dc(p / s) * max(min(|s|), 1e-4)`. Zero and negative scales are guarded.

### Parameters

- `ParamSlot` holds:
  - `path: GraphId[]`: the instance path from the root graph to the node
  - `key: NodePropName`
  - `width`: up to 4 `vec4f`s
  - an optional `pack(values) → number[]`, for CPU-derived values
- **Rebinding.** Every frame, the front end rebuilds the slot → Node binding from the
  current graph, alongside the flatten. Values are read through Prop reads.
- **Layout.** The params live in `var<storage, read> params: array<vec4f>`. A uniform
  can't be runtime-sized. Each compiled version owns its buffer and layout, as plan 0001
  already says.

### Prop reads through nested definitions

- path.ux's `nodePropValue` only reads one level up: nested instance copies have no bound
  definition.
- The app's `readNodeProp(path, key)` walks the chain itself: the root's GroupNode →
  its definition's subgraph → the nested GroupNode → its definition → …
  - The candidates are the outermost instance copy's prop, then each enclosing
    definition's copy, then the innermost definition's node.
  - The first one with `wasSet` wins. If none has it, the innermost definition's value
    is used.
- This gives live editing at any nesting depth. The hash uses it for compile-time props
  and scripts.
- Unresolved instances, whose definition failed to load, compile from their stale copy
  with a warning on the GroupNode.

### Shader graphs

- Each material compiles to `fn material_<id>(si: ShadeInput) -> Surface`, with one scope.
- `evalMaterial` switches on the id, with the default material as the fallback.

### Error mapping

- The emitter records line ranges → node paths.
- `getCompilationInfo` lines (1-based) are mapped back through them. Phase 4 wires up the
  display.

## Missing classes (also fixes a phase 2 bug)

- **The bug:** after loading a file with a removed class, `writeFile` and
  `snapshotDocument` throw "Unknown struct". `onSerializeUnknown` resolves the name in the
  global manager, which never saw the file's schema. As a result, every undoable op fails
  after such a load.
- **The fix,** in `onUnknownClass`:
  - **A graph node** (its schema fields include `inputs`, `outputs`, `props` and `pos`):
    synthesize `class extends MissingNode` and register it globally under the original
    struct name. Its STRUCT is the live `pathux.GraphNode` body (which keeps the
    `JSON.stringify(this.id)` and `_propList()` getters) plus the file-only fields.
    Verified in the pressure test: write, snapshot, JSON copy and reload all keep the
    fields and links.
  - **A socket:** the same with `MissingSocket extends NodeSocketBase`. Without it,
    `_loadSockets` drops the socket and its links.
  - **Anything else:** synthesize a plain class with the file's fields and register it
    globally under the original name, so it round-trips.
- `MissingNode` emits a codegen error plus a fallback. It is excluded from menus, and the
  delegate refuses it.

## Editors

- `ImplicitEditor` and `ShaderEditor` become `NodeEditor` subclasses.
  - Each has its own tagname, areaname and STRUCT name.
  - Each pushes and pops context the way `NodeEditorTab` does.
  - Each installs a `FamilyDelegate`.
- `nodegraph.defineGraphAPI(api)` is mounted at `document.implicitGraph` and at
  `document.materials[<id>].graph`.
- **Document changes.**
  - Editors subscribe to `onDocumentReplaced` in `init`, unsubscribe in `remove`, and call
    `view.refreshGraph`.
  - `loadFile` installs the document *before* the screen, so restored editors see the new
    document at init. The order is: resolve groups → set document → install screen →
    notify.
  - The shader editor saves its material id. When the material is gone (after undo or
    delete), it falls back to the active material.
- **Settling.** Each view's `pendingResolve` is a `SettleSource`.

## Nodes in this phase

- **Implicit:**
  - `ImpOutput`
  - `ImpSphere`, `ImpBox`
  - `ImpUnion`, `ImpSmoothUnion`
  - `ImpTransform`
  - `ImpSetMaterial`
  - `ImpPosition`
- **Both:** `ExprNode`, `MathValue`, `MathOp`, `VecCompose`, `VecSplit`.
- **Shader:** `ShdOutput`, a placeholder `ShdPrincipled`, `ShdGeometry`.
- **Internal:** `MissingNode`.

## Testing

- **Unit tests:**
  - Expression language: valid programs, each error class with its range, swizzle-set
    mixing, vector bool ops, and mixed scalar/vector built-ins.
  - Codegen:
    - golden WGSL
    - two instances of one group give distinct slots
    - nested-group live edits through `readNodeProp`
    - slot rebinding after a reconcile, after undo and after load
    - shared subtrees inside one scope are emitted once
    - expanded-size limits
    - a cycle (including one through a group) is refused
    - an illegal link created by `createGroup` gives an error and a fallback
    - zero-source boundaries
    - output-node rules
    - hash stability under delete+undo and unconnected adds
  - Missing classes: node, socket and plain struct each survive load → snapshot → save →
    reload with the class restored.
- **WGSL validation:** `tools/validate_wgsl.mjs` compiles each golden module, plus the
  const-fold hazard expressions, in NW over CDP, and asserts zero errors.
- **CDP smoke test:**
  - adding, connecting and grouping nodes
  - the family refusals
  - spec and script edits
  - undo, redo, save and load

## Risks

- **Discrete-GPU compile times** weren't measured. Phase 4 calibrates.
- **The per-frame front end** costs O(graph) CPU per frame while the image is still
  refining. It's fine for user-sized graphs. If profiling shows a cost, it can be
  gated on api change notifications later.

## Pressure test (2026-11-21)

A fresh agent attacked the draft with headless experiments and WGSL probes in NW (Intel
Xe3).

### Survived

- **Flattening and proxies:**
  - `sort()` flattening and its cycle reports through groups
  - `resolvedEdges()` gives the GroupNode's input socket for an unconnected boundary
  - each instance has its own subgraph copy
  - one-level `nodePropValue` read-through
- **Delegate and registration:**
  - the delegate sees `addBoundary.socketType`
  - `graph.*` and `implicit.*` struct naming
- **Missing classes:** node-schema detection, and a Node-shaped placeholder keeps its
  sockets and links.
- **Compile behaviour:** compilers inline calls, so expanded size is the right metric.
- **WGSL facts:**
  - `select` argument order and `atan2`
  - no `mod` built-in
  - shadowing built-ins is legal
  - `vec + scalar` arithmetic
  - recursion is rejected
- **Editor:** node frames rebuild socket rows by signature, so `syncGraph` after a spec
  change works.

### Broke, and how the plan changed

**Codegen**

| Problem | Change |
|---|---|
| `ParamSlot{ node }` went stale after reconcile, undo or load, which leave the hash unchanged. | Front end and back end split; slots rebound every frame from instance paths. |
| Nested groups weren't live, because nested copies have no definition. | App-side `readNodeProp` walks the definition chain. |
| Cycles weren't handled. | Delegate refusal, plus a codegen refusal. |
| `createGroup` can wire illegal links. | The codegen checks every link. |
| Size thresholds were about 10× too high. | Warn at 600, refuse at 3000, calibrated in phase 4. |

**Distance correction**

| Problem | Change |
|---|---|
| The twist and bend bound underestimated. | The correct singular-value bound, over the step ball. |
| The displace bound was wrong. | `1 + A·ω·Lg`. |
| Scale wasn't guarded. | Zero and negative scales are guarded. |

**Expression language**

| Problem | Change |
|---|---|
| WGSL const-eval failures from user literals fail the whole module. | Literals go through a runtime identity, plus NaN-safe helpers. |
| `&&`/`||` on vector bools, mixed swizzle sets, mixed scalar/vector built-ins and nested inline `%` don't map to WGSL. | Language rules plus helper functions. |

**Editors and hash**

| Problem | Change |
|---|---|
| `openAddMenu` can't be filtered. | App-built menus, with the view's add hotkey filtered out. |
| `MissingNode` would appear in both Add menus. | Excluded and refused. |
| The hash depended on `graph.nodes` order. | DFS from the output. |

**Missing classes (a phase 2 bug)**

| Problem | Change |
|---|---|
| Saving or snapshotting after loading a missing class throws. | Synthesized classes registered globally under the original name. |

### Gaps the plan missed, now added

- **Zero-source boundaries:** sockets with no resolved source fall back to their own
  default, or an empty SDF.
- **`MissingSocket`:** a removed socket class no longer drops its links on load.
- **Output-node rules:** exactly one output at the root, none inside definitions.
- **`s(q)` and materials:** an expression's Sdf output keeps the material of its nearest
  `s(q)` call.
- **ExprNode spec:** names are validated, and there's UI for the spec and the script.
- **Boundary sockets:** the delegate refuses path.ux's stock sockets, not just
  wrong-family ones.
- **GroupNode adds:** the delegate checks the ref's family.
- **Kernel hash:** it covers the materials as well as the implicit graph.
- **Load order:** the document is installed before the screen.
- **Shader editor:** falls back to the active material when its own is gone.
- **Params:** `var<storage, read>`, with multi-vec4 slots and pack functions.
- **Unresolved instances:** they compile from their stale copy with a warning.
- **Tooltips:** every node prop and socket default, including dynamic sockets.
- **Instance overrides:** script and spec overrides per instance are allowed.
- **Smooth operators:** a note on their lower-bound behaviour and the march safety
  factor.

### Still unverified

- discrete-GPU compile times
- the exact bend Jacobian (assumed to match twist)

## Phase 3 results (2026-11-21)

### Done and verified

- **Headless tests (37 pass).** They cover:
  - the expression language
  - codegen: goldens, groups, nested read-through, cycles, illegal links, output rules,
    size refusal, hash stability, slot rebinding after undo
  - missing node and socket classes
- **GPU validation.** All four WGSL goldens compile in NW, including a pipeline build, via
  `tools/validate_wgsl.mjs`. The goldens include one built from every const-fold hazard
  expression. A negative control (a literal `1.0 / 0.0`) is rejected, as it should be.
- **CDP smoke test in the running app:**
  - adding nodes
  - family, MissingNode, output-node and cycle refusals
  - expression spec edits through the op, and script edits through the datapath
  - grouping
  - live edits inside a definition reaching the params
  - undo, redo, save and load
  - compiling the live document and validating it on the GPU

### Changes from the plan

- **One compile path.** The front end and back end are a single pass. The compile is
  cheap, so the renderer runs it on every change check. The hash is a hash of the WGSL
  text, so it changes exactly when the code does. Slots hold `Node` objects, rebound on
  every compile, rather than id paths.
- **Two expression classes.** `ExprNode` became `ImpExpr` and `ShdExpr`, sharing
  `ExprNodeBase`. Allowed types and defaults differ by family, so one class per family is
  simpler than one class marked "both".
- **Spec edits on instances.** The spec is a struct field, not a prop, so it can't be
  overridden per group instance. `ExprSetSpecOp` refuses on instance levels. Script
  overrides per instance work, since the script is a prop.
- **Shader editor.** It shows the document's active material, addressed by id in its
  graph path. It saves no material id of its own.
- **Group Designer.** The editors build their own designer panel, so it gets the app font
  and a clearer hint. It starts as a collapsed rail on the right.
- **Add menus** come from one template: the header menu, Shift+A and a right-click on
  empty canvas.

### Not done yet

- **Constant-folding warnings** in the expression checker. The `xm_rt` routing makes them
  unnecessary for correctness.
- **Bend and Displace** nodes, and their distance bounds. They come with the phase 4 node
  set.
- **Nested read-through.** When a definition author overrides a value inside a nested
  instance, the copies in outer instances keep the old value until they reconcile. That
  happens when the outer definition is next exited. A user's own instance override
  always wins.
- **Error display.** Codegen messages aren't shown on node frames yet. Phase 4 wires that
  up together with `getCompilationInfo` line mapping.
