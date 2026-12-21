# Plan 0012: A text language for scenes

Status: pressure tested and revised (see the end); the app section needs a second test before phase 3. Not implemented.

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
| `use name from "file.implicit";` | a group made in the app and saved in a file (phase 3) |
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
| `run` | `check`, then shows it in the app | yes |
| `shot` | `run`, then writes an image once the render is done | yes |
| `save out.implicit` | writes the file | no |
| `probe x,y,z ...` | distance and material at points | yes |
| `functions [name]` | lists the language's functions and arguments, with the nodes' own descriptions | no |

Options for `shot`, which can be combined:

- `--views front,side,top,home`: several cameras in one labelled image.
- `--view normals|steps|...`: any of the renderer's debug views.
- `--only name` or `--only "mushroom(height: 1.5)"`: draws one binding or one call.
- `--section x=0`: cuts the scene with a plane, to show the inside. It's an Intersect with a Plane around
  the output, so the renderer needs nothing new.
- The scene is built and shown once for each `--only`, `--section` and sweep value, and the whole scene is shown
  again at the end. `--only` and `--section` build shaders both ways, since the cache keeps only the scenes in
  use. Sweeping a value usually doesn't.
- `--set name=value` overrides a constant, and `--sweep name=a,b,c` makes one picture for each value.

Messages:

- Every message has a file, line and column, the source line, and a suggestion when a name is close to a
  known one. The compiler reports all the errors it finds, not only the first.
- The codegen's messages (`NodeMessage`) name a node. The compiler keeps a map from graph and node id to
  source range, so they point at the text. Ids survive the trip to the app, so shader compiler errors map
  the same way. A node inside an instance maps through its group's definition.
- `check` reports `expandedSize` next to its limit of 3000. A sphere that's placed, painted and joined to
  the rest costs 4, so the limit is about 750 of them.

## Putting a scene in the app

- The tool sends the bytes of an `.implicit` file without a screen to `_debug.scene.show(name, bytes)`.
- **Every run is the same operation:** a new method of `FileIO` that installs the document as an untitled one
  with the scene's name, and never opens a dialog.
  - `path` is cleared each time, so Ctrl+S can't write a scene over the file that was open before.
  - The baseline is taken after installing, so a scene that was only run doesn't count as unsaved.
  - The first run puts the camera at the scene's home view. Later runs of that scene leave it alone.
  - The undo stack is reset, as when opening a file. The text is the history of a scene.
- **It refuses rather than lose work.** The app remembers the scene's name and the document it installed.
  - If that document is still open, it's compared with what was installed, leaving out node positions and
    render settings. A difference means it was edited in the node editor.
  - If another document is open, `files.dirty` decides.
  - `--force` goes ahead, and first writes the open document to `<scene>.replaced.implicit` next to the scene,
    or the next free number.
- **Render settings changed in the app carry over.** A setting carries over if it differs from what the text gave
  last time and the text doesn't name it now. So switching to Path Trace lasts, and deleting a line from
  `render { }` goes back to the default. The tool lists the settings that carried over, because `save` doesn't
  include them. If the text names a setting that was changed in the app, the text wins and the tool says so.
- **Knowing when a picture is ready.** Replacing the document doesn't wake the renderer, and until the new shader
  is built it keeps drawing the old scene.
  - `show` calls `kick()`. `shot` then waits for a newer `compileSerial`, for the live pipeline's hash to equal
    the scene's hash, and for the view to have all its samples.
  - A failed build or a scene over the size limit is an error with its messages, never a picture.
- `shot` changes the camera and debug view. The app remembers the originals, the tool restores them when it ends or
  fails, and the next run restores them if the tool was killed halfway.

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
  build.ts      buildScene(source, host) -> { document, sourceMap, messages }
src/graph/build.ts   add, feed and layout, moved from src/samples/builder.ts
tools/scene.mjs, tools/app_render.mjs   the latter shares waiting and screenshots with smoke_samples.mjs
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
     Expressions, so their hashes differ. Compare those by image, in phase 3.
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
- By hand in the app: first and later runs, a run over another file, the refusals, settings that carry over, a
  scene that doesn't compile, and a value edit that doesn't build a shader.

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

Not verified:

- Everything that needs the running app, above all the timing of `shot`.
- "Putting a scene in the app" was rewritten after this test, so the new design hasn't been tested itself. Give it
  its own pressure test before phase 3. Phases 1 and 2 don't depend on it.
