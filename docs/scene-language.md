# Scene language

A text language that builds a whole scene: the shape, materials and render settings. It compiles to the
same nodes the editors use, so a scene opens in the app like any other file. Every function is in
[scene-functions.md](scene-functions.md).

```scene
material clay = principled(#c87f4a, roughness: 0.4);
material floor = principled([0.5, 0.52, 0.55], roughness: 0.8);

let body = box(0.8, rounding: 0.05) - sphere(0.95);

out body.paint(clay) + plane(-0.8).paint(floor);
```

## Checking it

None of these need the app:

```sh
node tools/scene.mjs check scenes/tower.scene                 # messages, and the scene's size
node tools/scene.mjs save scenes/tower.scene tower.implicit   # a file for the app
node tools/scene.mjs functions                                # every function, one to a line
node tools/scene.mjs functions box                            # one function in full
```

- `check` reports every mistake it finds, each with its line and column.
- The size is the number of node evaluations in the shader. Above 600 it's slow to compile, and above 3000 it's
  refused. A sphere that's placed, painted and joined to the rest costs 4.
- `--set name=value` gives one of the scene's own lets another value, here and in the commands below.
- `scenes/` has examples. Five of them build the same scenes as the samples of the same name.

## Looking at it

These need the app running (`pnpm launch`). They find it by themselves; `--port` picks another instance.

```sh
node tools/scene.mjs shot scenes/tower.scene --out tower.png  # an image
node tools/scene.mjs run scenes/tower.scene                   # opens it in the app
node tools/scene.mjs probe scenes/tower.scene 0,0,0 1,0,0     # the distance and material at points
```

`shot` draws off screen. It doesn't change what's open in the app, and works while the window is hidden. It gives
one picture for each combination of these, on one sheet:

| Option | Gives |
|---|---|
| `--views front,top,30/20` | cameras: `home` (the default), `front`, `back`, `left`, `right`, `top`, `bottom`, or yaw/pitch in degrees |
| `--debug none,normals` | debug views: `normals`, `steps`, `material`, `albedo`, `depth`, `slope`, or `none` for the normal picture |
| `--only core` | one shape of the scene, or an expression: `--only "mushroom(height: 2)"`. It can be repeated |
| `--sweep r=0.1,0.2,0.3` | a picture for each value of a `let` |
| `--section x=0` | the scene cut open. The half away from the first camera stays; `"x<0"` or `"x>0"` picks one |

- All cameras look at the home view's target from its distance. `--zoom 2` goes twice as close, and
  `--target 0,1,0` looks at another point.
- `--path` draws it path traced, with 64 samples per pixel. `--samples` sets another number, for either kind.
- `--size 640x480` is the size of each picture. Without `--out`, the image goes to the system's temp folder.
- In the `material` debug view each material has a color of its own, which shows what `paint` reached.

`run` puts the scene in the app, for a person to look around in and edit:

- Running it again after a change keeps the camera. It also keeps render settings changed in the app, such as Path
  Trace, unless the text sets them. It says which it kept.
- Running another scene in between is fine: a scene gets its changed settings back when it's run again.
- It replaces the nodes. If they were changed in the app and not saved, or the open document is a file with unsaved
  changes of any kind, it refuses. `--force` goes ahead, and keeps the old document in `<scene>.replaced.implicit` next to the scene.
- What's in the app is a document without a file, so Save asks for a name and never writes to the scene.

## Statements

| Statement | Meaning |
|---|---|
| `let name = value;` | names a number, vector, shape or anything else |
| `material name = surface;` | adds a material. `redCap` is shown as "Red cap" in the app |
| `material name "Title" = surface;` | the same, with a title of its own |
| `fn name(a, b = 2) = value;` | a function of your own |
| `group name(a = 1, s: shape) { result }` | a node group (see Groups) |
| `shader group name(...) { result }` | a node group for materials |
| `import a, b from "file.scene";` | names from another scene (see Imports) |
| `use a, b as c from "file.implicit";` | node groups from a file the app saved (see Groups made in the app) |
| `render { setting: value, ... }` | render settings |
| `out shape;` | the shape to draw. A scene has exactly one |

- A name has to be defined before it's used, and can't be defined twice.
- `//` starts a comment.
- `{ let a = ...; result }` can stand for any value, and an `fn` can have one as its body:

```scene
fn post(height, radius = 0.1) {
  let half = height / 2;
  cylinder(radius, half).at([0, half, 0])
}

out post(2) + post(1, radius: 0.2).at([0.8, 0, 0]);
```

## Values

- **Numbers** and **vectors**: `0.5`, `[0, 1, 0]`. Math works on both. `v.x` takes a component, and `v.xz` several.
  Vectors can have two to four numbers, but the nodes only take three.
- **Colors**: `#c87f4a` is sRGB, as a color picker shows it. `[r, g, b]` is linear, as in the node editor.
- **Choices** are text: `noise(p, kind: "simplex")`.
- Rotations are in degrees. `sin`, `cos` and the like take radians, as in Expression scripts.

## Calling functions

- Arguments go in order or by name: `cylinder(0.5, 2)`, `cylinder(height: 2)`.
- `a.f(b)` is the same as `f(a, b)`, so changes to a shape read in the order they happen:
  `box().twist(35).at([0, 1, 0])` twists the box, then moves it.
- A single number works as a size, scale or color: `box(0.5)` is a cube.
- The names are those of the nodes, with these exceptions:

| Function | Node |
|---|---|
| `at(shape, translate, rotate:, scale:)` | Transform, which scales, then rotates, then moves |
| `rotate(shape, degrees)`, `scale(shape, factor)` | Transform |
| `paint(shape, material)` | Set Material |
| `join`, `cut`, `clip` | Smooth Union, Smooth Subtract, Smooth Intersect |

- Sizes follow the nodes: `box` takes the distance from its center to each face, and `cylinder` half its height.
- A material's texture moves with the shape when `paint` comes before `at`.

## Combining shapes

- `a + b` is a union, `a - b` cuts b out of a, and `a & b` keeps where they overlap. `&` goes before `+` and `-`,
  as `*` does.
- `a.join(b, 0.2)`, `a.cut(b, 0.2)` and `a.clip(b, 0.2)` do the same with a rounded edge of that size.
- `union` and `join` take any number of shapes, and loops:

```scene
let posts = union(for x in [-1, 1]: for z in range(3): cylinder(0.05, 0.5).at([x, 0, z - 1]));
let cloud = join(for i in range(6): sphere(rand(i, 0.2, 0.4)).at([i * 0.3 - 0.75, 0.9, 0]), blend: 0.15);

out posts + cloud;
```

- `range(n)` is 0 up to n - 1, and `range(from, to, step)` stops before `to`. A list works too.
- `rand(seed)` is a random number that stays the same for the same seed. Use another seed for each thing that
  should vary: `rand(i)`, `rand(i + 100)`.
- `mirror` adds a shape's mirror image without writing it out twice. It uses the part on the positive side of the
  axis, so the shape shouldn't cross to the other side: `arm.at([0.5, 0, 0]).mirror("x")`.
- Loops write out every copy. For many identical copies, `repeat` is far cheaper:

```scene
out box([0.4, 0.05, 0.4]).repeat([0, 0.25, 0], count: [0, 6, 0], neighbors: false);
```

## Fields

A field is a number or vector that changes over space. Math on one is done in the shader, by an Expression node.

- `p` is the point in the shape. In a material, `Plocal` is the point in the space of its `paint`, `P` the point in
  the world, `N` the normal, and `V` the direction to the camera.
- A noise reads `p` or `Plocal` by itself.

```scene
material rust = {
  let spots = noise(scale: 4, detail: 5);
  mixSurface(principled([0.05, 0.22, 0.26], roughness: 0.3), principled([0.36, 0.13, 0.05], roughness: 0.95), spots)
}

out sphere(1).displace(noise(warp(p, strength: 0.4), scale: 1.5)).paint(rust);
```

- A node with several outputs is read with a dot: `cells(p).cell`.
- Math on constants and on fields is written the same way:

```scene
let depth = 0.1;
let dents = noise(p, scale: 3) + 0.2 * sin(p.y * 20);

material dusty = principled(mix([0.5, 0.2, 0.1], [0.7, 0.65, 0.6], smoothstep(0.2, 0.8, N.y)));

out sphere(1).displace(depth * dents).paint(dusty);
```

- **Name the numbers you want to tune.** A named number is an input of the Expression node, so changing it is
  instant. One written into the math is part of the shader, which has to be built again.
- `displace` works out how steep a field is by itself. When it can't, it warns, and `steepness` sets it by hand. That
  happens when a field is divided by another field, and where it jumps, as with `select` or `floor`.
- `field` makes a shape from a distance function written by hand. `lipschitz` is the most the result can change per
  unit of distance. A shape can be called with a point, for its distance there:

```scene
let core = box(0.4, rounding: 0.1);

out field(lipschitz: 1.75) {
  let q = p * 5;
  let wave = dot(sin(q), cos(q.yzx)) / 5;
  max(abs(wave) - 0.05, core(p) - 0.6)
};
```

## Groups

A group is a function that stays a function: in the app it's one node, which can be opened, edited and used again.

```scene
material red = principled([0.68, 0.06, 0.04], roughness: 0.3);
material brown = principled([0.36, 0.2, 0.09], roughness: 0.5);

/// A lamp standing on the origin
group lamp(
  /// From the ground to the middle of the shade
  height = 0.8,
  shade: material = red
) {
  let half = height / 2;
  cylinder(0.04, half).at([0, half, 0]) + sphere(0.2).at([0, height, 0]).paint(shade)
}

out lamp() + lamp(1.2, shade: brown).at([1, 0, 0]);
```

- A parameter needs a default or a type: `float`, `vec3`, `color`, `shape`, `surface` or `material`. A shape has no
  default.
- `///` before a group or a parameter is its tooltip.
- A group can use what's defined above it, other groups included.
- For several results, end the body with `{ shape: a, top: h }`, and read them as `g.top`.
- **Some arguments are settings of a node**, marked as such in [scene-functions.md](scene-functions.md): `rotate`,
  `scale`, `material`, `kind` and others. A group's parameter can fill one, but there are limits an `fn` doesn't have:
  - no math on the parameter: `rotate: tilt` works, `rotate: [0, 0, angle]` doesn't
  - it can't be passed on to a setting of another group
- A loop's count can't come from a parameter either.
- So use `fn` by default, and `group` for parts you want to adjust in the app. Neither draws faster than the other.

## Imports

```scene
import mushroom from "mushroom.scene";

out mushroom() + mushroom(height: 1.4, cap: 0.5).at([1, 0, 0]);
```

- Anything with a name can be imported. The path is relative to the file with the import.
- The materials and groups an imported name uses come along. The file's `out` and `render` are ignored, so a file of
  parts can draw them for a look.
- A group whose name is already taken is stored as `file.name` in the document.

## Groups made in the app

`use` takes node groups out of a file that the app saved:

```
use mushroom as toadstool, "parts.leg" as leg from "../samples/groups.implicit";

out toadstool(1.2, capMaterial: blue) + leg().at([1, 0, 0]);
```

- The app names new groups `implicit_group_1` and so on; `as` gives them a better name here. A name with a dot or
  a space goes in quotes. A wrong name lists the ones there are.
- The arguments are the group's inputs, and then the settings it exposes. A setting with a label of its own is
  named after that: "Cap material" is `capMaterial`. A wrong argument lists them all.
- The groups and materials it needs come along, under other names where one is taken.
- The group is copied, so later changes to that file show up the next time the scene is compiled.

## Fast edits

Changing a value reuses the shader the app already has. Changing which nodes there are builds a new one, and so do
these values:

- a scale going from even to uneven, or back
- `subsurface` leaving or reaching 0
- a number written into a field's math, instead of a named one
- with `neighbors` on, a `repeat` spacing leaving or reaching 0 on an axis
