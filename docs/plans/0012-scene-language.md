# Plan 0012: A text language for scenes

Status: done. All three phases were pressure tested and revised first (see the end).

## Goal

- A small text language that builds a whole scene: the implicit graph, materials, groups and render
  settings.
- It's for writing scenes quickly in many small steps, mostly by an LLM working from the command line:
  edit a line, run one command, look at one image and a short list of messages.
- It compiles to ordinary nodes and groups. The file format, renderer and
  editors don't change. One small node is new (Mirror), and one codegen warning gets fixed.
- Not in this plan: two-way sync with the node editor, a text editor in the app, animation.

## Decisions

- **The text owns the scene.** Running it again replaces what it built, including any node edits made
  in the app since. The tool refuses to do that without `--force`, which keeps a copy.
- **A language of its own, not a TypeScript builder.** JavaScript can't overload operators, so field math
  would stay in strings, and a scene would be arbitrary code. The parser and type rules of the
  Expression node (`src/graph/expr/`) are a starting point.
- **Rebuild the whole document on each run. Don't patch the open one.** See "Why rebuilding is enough".
- **The compiler runs in Node**, in the command line tool, the way `tools/make_samples.mjs` runs the
  sample builders. The app only receives a document. So the compiler can change without restarting the
  app, imports read from disk, and checking a scene needs no app at all.

## Example

```
material stone  = principled([0.72, 0.66, 0.56], roughness: 0.7);
material glass  = principled([0.06, 0.10, 0.16], roughness: 0.15);
material ground = principled([0.32, 0.36, 0.30], roughness: 0.9);

let core   = box([0.4, 1.5, 0.4], rounding: 0.02).paint(glass);
let floors = box([0.48, 0.05, 0.48], rounding: 0.02)
  .repeat([0, 0.25, 0], count: [0, 6, 0], neighbors: false).paint(stone);

out (core + floors)
  .twist(35, reach: 0.7)
  .rotate([0, 0, -90]).bend(9, reach: 1.9).rotate([0, 0, 90])
  + plane(offset: -1.5).paint(ground);
```

This is the `tower` sample, about 20 lines of TypeScript today.

## The language

### Statements

| Statement | Meaning |
|---|---|
| `let name = expr;` | names a number, vector, field or shape |
| `material name = surface;` | a material; `{ lets; result }` works as the surface too. `redCap` is shown as "Red cap"; `material wood "Wood (Gabor)" = ...` sets another name |
| `group name(params) { lets; result }` | a node group (see Groups) |
| `shader group name(params) { ... }` | the same, for materials |
| `fn name(params) = expr;` or `{ ... }` | expanded in place, leaves no trace in the document |
| `render { key: value, ... }` | render settings, by their `RenderSettings` field names |
| `import a, b from "file.scene";` | groups, fns, materials and constants of another scene |
| `use name, other as mine from "file.implicit";` | groups made in the app and saved in a file |
| `out shape;` | the shape to draw; exactly one |

- Names must be defined before they're used, which also rules out recursion.
- `&` binds like `*`, so `a + b & c` is `a + (b & c)`. `+` and `-` are left to right.
- `//` starts a comment. `///` before a group or parameter becomes its tooltip.
- Statements end with `;`, as lets do in Expression scripts.

### Values

- Numbers, `[x, y, z]` vectors, `true`, `false`, and strings for choices: `noise(p, kind: "simplex")`.
  Choices match the node's own names without regard to case or spaces.
- `#c87f4a` is a color in sRGB, converted to linear. `[r, g, b]` is linear, as in the node editor.
- Every function argument can be given by name. Positional ones follow the node's inputs, then its settings,
  in the order the node declares them. `plane` is the exception: `offset` comes first.
- **The compiler checks and converts every value itself.** The properties don't: a wrong choice only logs to
  the console, and a number given for a vector stores undefined components.
  - A number works as a vector for `size`, `scale`, `subsurfaceRadius` and colors. Elsewhere it's an error
    that names the likely argument.
  - An input without a default, such as a noise's Vector, ignores a stored value. A constant for it is
    linked, through a Combine XYZ node.
- `rand(i)` and `rand(i, low, high)` give a fixed random number while compiling, for scattering copies in loops.
  `%` is floored, as in scripts.

### Functions come from the node registry

- A node's name is its class name without the prefix, in lower case: `ImpRockDetail` is `rockDetail`.
- A few have a hand-written name, because the plain one collides with an Expression built-in or reads badly:
  - `ImpSmoothUnion`, `ImpSmoothSubtract` and `ImpSmoothIntersect` are `join`, `cut` and `clip`
  - `ImpSetMaterial` is `paint`
  - `ImpTransform` is `at(translate, rotate:, scale:)`, with `rotate(v)` and `scale(v)` as short forms
  - `ShdMixSurface` is `mixSurface`, `TexSparse` is `spot`
- Argument names are the socket and property keys, so there's nothing to keep in sync.
- Names are looked up per graph, implicit or shader. The Output and Expression nodes have no function:
  `out`, `material` and field math make them.
- A test goes through the other listed node classes and fails if one has no function, or if two in one graph
  share a name.
- `m.top` is an output and `m.top()` is a method, so the two can't be confused.
- A function whose first argument is a shape can be called as a method: `s.twist(35)` is `twist(s, 35)`.
- A node with several outputs is read with a dot: `cells(p).cell`.

### Shapes

- `a + b` is Union, `a - b` Subtract, `a & b` Intersect.
- `union(...)` takes any number of shapes and loops, separated by commas:
  `union(for i in range(8): post.at([i, 0, 0]), ground)`. Loops are unrolled while compiling. It pairs the
  shapes up evenly, as `unite` in the samples does; `a + b + c` is `(a + b) + c`.
- A `let` used twice is one node with two links. Each call of an `fn` makes new nodes.
- `s.mirror("x")` keeps a shape and adds its mirror image. It's a new Mirror node, which evaluates the shape
  once, at `vec3(abs(p.x), p.yz)`. The shape has to stay on the positive side of the plane, or it's cut
  off there.
  - An Expression node could do the same, but it drops `SdfHit.near`, which makes twisted and displaced
    shapes too dark in the preview, and it turns on `near` for the whole scene (about 9% per evaluation).

### Fields

- `p` is the point in the shape graph. Materials have `P`, `Plocal`, `N` and `V`. Both mean what they mean
  in Expression scripts.
- An expression that depends on one of those, or on a noise, is a field. Everything else is a constant and
  is computed while compiling.
- Field arithmetic becomes one Expression node. Noises and other nodes inside it become its linked inputs.
  So `rock.displace(amp * noise(p, scale: 3) + 0.01 * sin(p.y * 40))` is Noise, Expression, Displace.
- **Constants in a field.** The largest constant part is computed while compiling.
  - If it contains a name, it becomes one input of the Expression: `amp * 2 * sin(p.y)` gets an input for
    `amp * 2`. A lone name keeps its name, others are numbered, and names are made unique, so two calls of
    one `fn` can't share an input by accident.
  - If it's only literals, it stays in the script.
  - This matters for speed. A script's text is part of the shader, so changing a literal in it builds the
    shader again, while an input is a parameter. So name a number to tune it.
  - It also keeps slope bounds: the codegen can't bound a division by an expression, but it can by an input.
    In a group, `h / 2` on a parameter can't be computed ahead, so using it as a divisor still warns.
- Lets inside a field stay lets in the script, renamed if they clash with a built-in or an outer name.
  Pasting them in place would grow without limit.
- `noise(p)` leaves Vector unlinked, because that's its default. `noise(p * 3)` links an Expression.
- A `let` that holds a field is evaluated in the space of whatever uses it, like the Position node.
- `field(lipschitz: 1.75) { lets; result }` is an Expression node with a shape output: a distance
  function written by hand. Shapes in scope can be called in it, as `s(q)`.

### Groups

```
/// A mushroom standing on the origin
group mushroom(height = 0.8, cap = 0.4, capMaterial: material = red) {
  let half = height * 0.5;
  let stem = capsule(half, 0.1).at([0, half, 0]).paint(bark);
  let dome = sphere(cap).cut(plane(offset: -0.05), 0.08).at([0, height, 0]).paint(capMaterial);
  stem.join(dome, 0.06)
}

out mushroom(height: 1.5, cap: 0.62).at([0.15, -1, -0.35]) + mushroom(capMaterial: brown);
```

- A `group` becomes a `GroupDef` in the document's `GroupStore`, with its name as the ref. Each call is a
  `GroupNode`.
- A parameter's type comes from its default, or is written: `float`, `vec3`, `color`, `shape`, `surface`,
  `material`. A shape parameter has no default.
- Several outputs: end the body with `{ shape: a, top: h }`, and read `m.top`.
- Groups can call groups defined above them.
- A group can use shapes and fields defined outside it. They're built again inside the definition, since a link
  can't cross graphs.
- A loop count can't depend on a parameter, because the group is compiled once.
- If an import brings in a group whose name is taken, it's stored as `file.name`. `GroupStore.save` would
  silently replace the first one. An import also brings the groups and materials it uses.
- `use` copies a group out of a saved file, with the groups and materials it needs.
  - The app names groups `implicit_group_1` and can't rename them, so `as` gives them a name. A ref that isn't an
    identifier goes in quotes.
  - Arguments are the group's inputs by their keys, then its exposed settings. A setting with a label is named after it
    ("Cap material" is `capMaterial`), and the others after their property.
  - Material ids are changed to the scene's, inside nested instances too. An unknown id means the file's first
    material, as in the app.
- Implicit and shader groups share one set of names, because `GroupStore` finds them by ref alone.
- **Inputs and settings differ.** Some node values are inputs, which can be linked. Others are settings
  (properties), which can't: `material`, `rotate`, `scale`, `spacing`, `count`, `reach`, `kind`.

| A parameter used as | Becomes | Math on it |
|---|---|---|
| an input | a group socket | allowed; it becomes nodes in the group |
| a setting | an exposed setting for each node that uses it; a call writes the instance's values | an error that suggests `fn` |
| both | both, and a call sets both | on the input only |

- So a group can't take a single angle: `rotate([0, 0, a])` is math on a setting. It can take a whole vector.
  If this gets in the way, make Rotate an input of Transform, which helps the node editor too.
- A setting parameter can't be passed on to a group inside the group. An `ExposedEntry` names a node of
  its own definition, and can't reach into a nested instance. That's an error which suggests `fn`.
- `fn` has none of these limits, and takes loops, materials and shapes at any depth.
- Neither saves GPU work: the codegen compiles every instance separately. Identical copies should use
  `repeat`.

## Why rebuilding is enough

- The renderer builds shaders only when `CompiledScene.hash` changes, and that covers the WGSL and not the
  values (`SceneManager.check`). Names in the WGSL come from the order nodes are visited in, so the same
  structure gives the same text.
- Measured in Node on the current samples:
  - Building a document takes 1 to 62 ms and its codegen 2 to 18 ms. The largest, `elf`, has 96 nodes.
  - The hash is the same after writing a document to a file and reading it back, for all five samples tried.
  - Changing Box sizes, a translation and a rotation keeps the hash. So does changing a named input of an
    Expression.
  - These change it:
    - a literal in an Expression's script
    - a scale going from even to uneven
    - `subsurface` leaving or reaching 0
    - with `neighbors` on, a `spacing` axis leaving or reaching 0
- So nodes don't need ids that survive edits. Cameras and the window's layout aren't in the document and
  stay as they are.
- What's lost on each run: node positions, the selection, and which group definition is open. The compiler
  lays the graphs out itself, with the `layout` the samples use.

## Command line

`node tools/scene.mjs <command> file.scene [options]`

| Command | Does | Needs the app |
|---|---|---|
| `check` | compiles to WGSL, prints messages and the scene's size | no |
| `save out.implicit` | writes the file | no |
| `functions [name]` | lists the language's functions and arguments, with the nodes' own descriptions | no |
| `shot` | draws the scene into an image, off screen | yes |
| `run` | `check`, then opens it in the app for the user | yes |
| `probe x,y,z ...` | distance and material at points | yes |

- **Only `run` changes what's open in the app.** `shot` and `probe` work on a document of their own.
- `--set name=value` gives a top-level `let` of the scene itself another value, in every command that takes a scene.
  The value is an expression.

Options for `shot`, which can be combined. There's one picture for each combination, all in one labelled image:

- `--views front,side,home,30/20`: cameras around the home view's target, at its distance. `--zoom` and `--target` change those.
- `--debug normals,steps`: the renderer's debug views.
- `--only name` or `--only "mushroom(height: 1.5)"`: draws one shape, or an expression of the scene's names. It can
  be given several times. "Never used" warnings are left out then.
- `--section x=0`: cuts the scene with a plane, and paints the cut. It's an Intersect with a Plane around the output,
  so the renderer needs nothing new. The half away from the first camera stays; `x<0` or `x>0` picks one.
- `--sweep name=a,b,c`: a picture for each value. Every variant is compiled before the app draws any.
- `--path` and `--samples`: path tracing has to be asked for, with 64 samples unless it's told otherwise. A scene's own
  settings can take minutes: `elf` asks for 512 samples.

Messages:

- Every message has a file, line and column, the source line, and a suggestion when a name is close to a
  known one. The compiler reports all the errors it finds, not only the first.
- The codegen's messages (`NodeMessage`) name a node. The compiler keeps a map from graph and node id to
  source range, so they point at the text. Ids survive the trip to the app, so shader compiler errors map
  the same way. A node inside an instance maps through its group's definition.
- `check` reports `expandedSize` next to its limit of 3000. A sphere that's placed, painted and joined to
  the rest costs 4, so the limit is about 750 of them.

## Putting a scene in the app

The tool calls `_debug.scene` in the app over CDP: `src/core/scene_tool.ts`. Documents go in as the bytes of an
`.implicit` file.

**Pictures (`shot`)** come from `src/render/offscreen.ts`:

- It has its own `SceneManager`, `RenderView`s, canvases and render settings, on the app's GPU device. So the open
  document, its cameras, its samples and unsaved changes don't matter, and nothing has to be put back if the tool is killed.
- Its loop doesn't use animation frames, which stop in a hidden window and slow down in a minimized one. It goes
  on when the GPU finishes a submit or a pipeline is built.
- It fails when the device is lost, or an error scope catches something. The views count samples on the CPU, so
  they would finish with a black picture.
- It knows when a picture is done, because it steps the views itself: the live pipeline has the document's hash
  and the right kernel, and every view has all its samples and is denoised.
- Pictures of one scene render together. A newer request stops an older one, and each has a deadline.
- A scene that can't be drawn gives its messages, never a picture. A failed build is tried again the next time.

**Opening a scene (`run`)** is `FileIO.show`:

- It installs the document as an untitled one with the scene's name, and never opens a dialog. If it can't, it says why.
  - `path` is cleared, so Ctrl+S can't write a scene over the file that was open before.
  - The baseline is taken after installing, so a scene that was only run doesn't count as unsaved.
  - The undo stack is reset, as when opening a file. The text is the history of a scene.
- **It refuses rather than lose work:** whenever there are unsaved changes, with one exception. In a document that came
  from the tool and has no file, changes to the render settings and the layout don't count.
  - What does count is a difference in `documentContent`: without render settings, node positions, id counters and the
    order of the nodes. An undone edit leaves those last two changed, and replaces the `Document` object.
  - When another scene takes its place, the settings are kept until the first one is run again.
  - `--force` goes ahead, and the tool first writes the open document to `<scene>.replaced.implicit` next to the
    scene, or the next free number.
- **Running the same file again** (by its full path) keeps what was changed in the app:
  - The camera stays, unless the text's home view changed.
  - A render setting that differs from what the text gave last time stays, if the text doesn't set it now. So switching to
    Path Trace lasts, and deleting a line from `render { }` goes back to the default. The tool lists these settings.
  - If the text sets one that was changed in the app, the text wins and the tool says so.
  - The values are compared as the app read them. The file holds 32-bit floats, so 0.7 comes back as another number.

**An app that's older than the tool** has another hash for the same document. `shot` refuses then, and `run` warns.

## Code

```
src/scene_lang/
  lexer.ts      tokens; shares the number and name rules with src/graph/expr/lexer.ts
  ast.ts, parser.ts
  names.ts      function names from the node registry
  values.ts     constants, fields, shapes, surfaces
  eval.ts       runs the program: constants, loops, fn calls
  fields.ts     field expressions to Expression nodes
  groups.ts     group definitions and calls
  use.ts        groups from files of the app's
  build.ts      buildScene(source, host) -> { document, sourceMap, messages }
src/graph/build.ts   add, feed and layout, moved from src/samples/builder.ts
tools/scene.mjs, scene_args.mjs, scene_app.mjs   the command line, its options, and the app's side of CDP
src/core/scene_tool.ts, src/render/offscreen.ts, src/render/probe.ts   what the app does for it
docs/scene-language.md   the guide, with the function list generated from the nodes
scenes/*.scene
```

- `src/scene_lang/` is headless and imports `pathux_core`, so tests can import it. The app doesn't bundle it.
- `eval.ts` makes a graph of values, and lowering turns it into nodes with one memo for each graph. That gives
  shared lets, and shapes rebuilt inside groups, without special cases.
- The Mirror node is one new struct class, so the samples and `tests/golden/schema.txt` are regenerated once, and
  it gets a scene in `tests/golden/lip/`.
- `warnUnresolved` in `compile.ts` says "didn't load" about every group nested in another, although they render
  correctly. A nested copy has no definition of its own, and the check has to follow its owner's, as
  `readprop.ts` does. Fixed in phase 2, or `check` would repeat it on every run.
- `#`, `[`, `:` and the rest aren't tokens in Expression scripts and must stay errors there, so the scene
  lexer is separate.

## Phases

1. **Core.** Parser, names, value checks, constants, shapes, materials, `fn`, loops, `render`, messages, `check`, `save`
   and `functions`.
   - Port `tower`, `blend`, `colonnade` and `elf`. Each must have the same hash and parameters as its
     TypeScript builder. `elf` uses an `fn` with a side parameter for its pairs, as the builder does.
2. **Fields and groups.** Expression lowering, `field`, `mirror`, `group`, `shader group`, `import`.
   - The Mirror node and the `warnUnresolved` fix.
   - Port `gyroid`, with the same hash. `materials` and `groups` use Math nodes where the language makes
     Expressions, so their hashes differ. They weren't ported.
3. **The loop.** `run`, `shot` with its options, `probe`, `use`.
4. **Later, if wanted:** export from a graph to text, writing slider edits back to literals, a text panel.

## Tests

- `tests/scene_lang.test.ts`: the parser, each error message with its position, constants, loops, and every
  function against its node.
- The ports above against the TypeScript builders, by hash and by `writeParams`.
- Building a scene twice gives the same bytes. Changing a number outside a field keeps the hash, except in the
  cases listed under "Why rebuilding is enough".
- Wrong values: an unknown choice, a number for a vector, a constant for a noise's Vector.
- Groups: socket, setting and both kinds of parameter; a shape parameter; nested groups; several outputs; the
  errors for math on a setting, for passing one on and for a loop count; a shape from outside; clashing imports.
- A field's bound comes out the same as for the hand-built nodes, with no steepness warning.
- `tests/file_io.test.ts`: the new method clears the path, sets the baseline and never asks.
- `tests/scene_lang_tool.test.ts`: `use`, `--set`, `--only`, `--section`. `tests/offscreen_sim.test.ts`: pictures on the fake GPU.
- By hand in the app: first and later runs, a run over another file, the refusals, settings that carry over, pictures in a
  minimized and a hidden window, and while a dialog is open.

## What phase 1 changed

- `tower`, `blend`, `colonnade` and `elf` in `scenes/` have the same hash and parameters as their samples.
- `join` takes any number of shapes and loops, like `union`.
- A node's output can already be linked without math: `displace(noise(p))`, `cells(p).cell`, `[p.x, 0, 0]`. The last
  uses Combine and Separate XYZ, which have no slope bound, so Displace warns. Phase 2 should make an Expression
  of it.
- `p` in a material is an error, although a noise there would read `Plocal` by itself.
- "Never used" warnings only appear when there are no errors, since they'd mostly follow from them.

## What phase 2 changed

- `gyroid` has the same hash and parameters as its sample. `scenes/mushrooms.scene` imports a group from
  `scenes/mushroom.scene`, and rendered correctly in the app in both modes.
- An unnamed constant is a literal, and a named one an input. Loop variables and `fn` parameters count as names.
- Shapes can be called in any field, and not only inside `field`. Displace can't bound them, so it warns.
- Vectors can have two to four numbers, since `p.xz` is so common in distance functions.
- A group's parameter can also fill a choice or a switch, with a default that's text or `true` or `false`.
- `file.name` is only for imports. A group of the scene itself always keeps its own name.
- An imported file's materials are added when something uses them, and never otherwise.
- GroupDef has no description, so a group's `///` comment goes on its outputs.
- Mirror passed `tools/lipschitz_check.mjs`, with a slope of at most 1.0000.

## Pressure test (fresh subagent, headless; the app wasn't used)

Claims that survived:

- The same structure gives the same WGSL: hash and parameters match after a file round trip for all 14 samples.
- A shape can be a group input, with the instance under a Transform, and groups can have several outputs.
- Settings exposed on a group can be set for each instance, and survive saving and loading twice.
- Node ids are stable and unique, and the compiler runs in Node (about 2 s with bundling).
- `p` follows the space of whatever uses it, also when passed into a group.
- `tower`, lowered by hand as this plan says, has the same hash and parameters as the sample.

Claims that broke, and what changed:

| Claim | What was wrong | Change |
|---|---|---|
| A `DocumentToolOp` can swap in later runs | nothing wakes the renderer; Ctrl+S could write a scene over another open file; a scene run twice counted as unsaved; undo caused false refusals | one install path without undo; `kick()`; refusals compare content |
| `shot` knows when it's done | a failed or unfinished build leaves the previous scene on screen | it waits for the scene's own hash, and fails on errors |
| Settings the text doesn't name keep their values | the result depended on old runs of the text | only changes made in the app carry over |
| All ported samples match by hash | `materials` and `groups` use other nodes; union order changes the hash | hash tests for five samples, images for two; union order is specified |
| Numbers outside fields never change the hash | three exceptions | listed |
| Values can go straight to the nodes | wrong choices, numbers for vectors and constants for Vector were ignored without a message | the compiler checks and converts them |
| A named constant becomes an input | `amp * 2` was ambiguous; two inputs could share a name; divisions lost their bound | the largest constant part becomes one uniquely named input |
| `mirror` can be an Expression | it drops `near`, so warped shapes get too dark | a Mirror node |
| Derived names don't collide | Output and Expression exist in both graphs; lets could hit built-ins | names per graph; lets are renamed |
| Groups need nothing special | outside shapes can't be linked; imports could replace a group; nested groups warn falsely | see Groups and Code |

The app section was rewritten after this test, so it got its own.

## Second pressure test, before phase 3 (fresh subagent, in the running app)

Claims that survived:

- The compiler and the app get the same hash for the same scene, and a value edit builds no shader.
- Only `kick()` wakes the renderer. Running a scene twice doesn't count as unsaved.
- `probe` needs nothing installed. Oversized scenes and failed builds show up in `SceneManager.messages()`.

Claims that broke, and what changed:

| Claim | What was wrong | Change |
|---|---|---|
| `shot` waits for `compileSerial`, the hash and all samples | in 4 of 7 first runs that was true while the view still had the old scene's samples; path tracing and the denoiser weren't covered | `shot` renders off screen and steps the views itself |
| `shot` borrows the camera and debug view, and restores them | a killed tool leaves them changed; a hidden window never gives a screenshot, a minimized one gives a broken one | the same |
| `shot` uses the scene's render settings | path tracing `elf` takes minutes | the preview, unless `--path` is given |
| A difference from what was installed means an edit | an undone edit leaves `idgen` changed, and undo replaces the `Document` | `documentContent` |
| `files.dirty` decides about another scene | switching to Path Trace made it refuse | content decides for a document that came from the tool and has no file |
| Carried-over settings compare with the text | 32-bit floats made every one look changed | they compare with what the app read |
| A method that never opens a dialog is enough | a busy app or bad data gave a plain `false` | `show` returns the reason |
| `--section x=0` shows the inside | from the home view it showed the outside | the half away from the camera stays; the cut has its own material |
| `use name from` | the app's group names, materials, nested groups and exposed settings had no rules | see Groups |
| The scene is known by its name | two folders can have one of the same name | its full path |

Known and left as they are:

- Every run frames the node editors anew, besides what "Why rebuilding is enough" lists.
- `--set` can't change an import's constants or a group's parameters.

## Third test, of the finished phase 3 (fresh subagent, in the running app)

It tried to break the tool by using it. What it found, all fixed:

| What went wrong | Cause | Fix |
|---|---|---|
| `use leg as foot` drew the wrong shape without a message, when `leg` contains a `foot` | the copier told the group that was asked for by its name | it's told by its ref, and a taken name is never given twice |
| `shot` wrote a black picture and reported success after a device loss or a failed buffer | nothing looked at the device | see Pictures |
| `run` dropped changed settings of a scene that had been saved as a file | every document from the tool had the exception | only one without a file has it |
| `--sweep` over a home setting drew the same view each time | the cameras came from the scene without the sweep | each variant has its own cameras and cut |
| `run` refused after a deleted node was brought back by undo | undo puts it at the end of the list | the order doesn't count |
| Stack traces for an unwritable file, a huge sheet, and the app closing during a shot | | messages |

It also found names like `constructor` accepted as views, labels in other alphabets giving bad argument names, and
warnings about unknown classes from `use`.

What held up: 90 shots in a row without growth in memory, two shots at once, a killed tool, shots while the app is path
tracing, odd paths, the distances and materials of `probe`, and `use` with nested groups, overrides and shader groups.

Not tested: running out of GPU memory for real (a refused allocation was simulated), Ctrl+C on the tool, undoing the
creation of a group before running again, and the image comparison of ports of `materials` and `groups`.
