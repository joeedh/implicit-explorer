# User guide

Implicit Explorer builds 3D shapes from distance fields in a node graph, gives them materials in a
second node graph, and renders the result while you edit. To build and start it, see
[setup.md](setup.md).

## The window

- **Menu bar:** File and Edit.
- **Render:** the image, with the Render, Lighting and Stats panels.
- **Implicit Graph:** the nodes that build the shape.
- **Shader Graph:** the nodes of one material, and the Materials panel.

You can drag the borders between editors, and drag the panels to other edges or float them. Files
save the layout. Every control has a tooltip.

A good way to start is File > Samples. Each sample shows one part of the app:

| Sample | Shows |
|---|---|
| Blend | smooth unions, intersections and subtractions |
| Tower | Twist and Bend |
| Colonnade | one column, repeated |
| Gyroid | a shell made by an Expression node |
| Candy Fractal | a rainbow Menger sponge with three levels of recursive tunnels |
| Materials | metals, noise and mixed surfaces |
| Room | path traced light from a glowing ceiling |
| Subsurface | wax, jade and a thin sheet of skin, lit through by the sun |
| Elf | a bust in metres, with skin that scatters light: the ears glow against the sun |
| Groups | one group, used three times with different settings |
| Terrain | hills from ridged and smooth noise |
| Rocks | Rock Detail on boulders, and cracked mud from Cells |
| Noise patterns | Gabor, spot, eroded, cell, wavelet and warped noise in materials |
| Bumps | bump maps from noise, on a twisted shape and on repeated tiles |

## Files

- Files end in `.implicit`. They hold both graphs, the materials, the groups, the render settings
  and the window's layout.
- Ctrl+S saves to the open file. Save As picks another.
- New, Open, Samples and closing the window ask first if there are unsaved changes.
- Samples open as untitled copies, so saving never overwrites them. A file from a newer version of
  the app also opens untitled, because saving it would drop what this version doesn't know.
- Changes inside a group definition can make a saved document count as changed again when you leave
  the definition.

## Looking around

| In the render | |
|---|---|
| Middle drag, or Alt + left drag | Orbit |
| Shift + middle drag, or Shift + Alt + left drag | Pan |
| Ctrl + middle drag, or Ctrl + Alt + left drag | Move closer or away |
| Wheel | Move closer or away |
| Reset view | Back to the default camera |

The camera belongs to the Render editor, so moving it isn't an edit and can't be undone.

## Working with nodes

| In either graph | |
|---|---|
| Shift+A, or right-click on empty space | Add a node; type to filter the list |
| Drag from one socket to another | Link them |
| Left drag on empty space | Box select; Shift adds to the selection |
| Click a link | Select it; Delete then removes it |
| Middle or right drag, or Space + left drag | Pan |
| Wheel | Zoom |
| Home, or Frame all | Show the whole graph |
| Delete | Delete the selection |
| Shift+D | Duplicate |
| Ctrl+G | Put the selected nodes in a group |
| Ctrl+Alt+G | Ungroup |
| Tab | Edit the selected group's definition, or leave it |
| Right-click a node | Its menu |

- The **Node** panel shows the selected node's settings. Anything you can set there you can also set
  on the node.
- A badge on a node means that the compiler has something to say about it. Its tooltip says what.
- An input with a link uses the link, and its own value is ignored until you remove the link.
- A number linked to a vector or color input sets all three components.
- In a large graph, the values on the nodes appear a moment after the nodes, starting near the
  middle of the view. While you zoom far out or move the view, they wait.
- When an edit isn't allowed, the editor's header says why, until you click again.

### Undo

Ctrl+Z undoes, and Ctrl+Shift+Z or Ctrl+Y redoes. The Edit menu has both.

## Building a shape

Every shape is a *distance field*: a function that gives the distance to the nearest surface, and
is negative inside. Nodes pass these along their orange links, and the **Output** node takes the
one to draw.

- **Primitives** (Sphere, Box, Torus, Cylinder, Capsule, Plane) sit at the origin.
- **Transform** moves, rotates and scales.
- **Union**, **Intersect** and **Subtract** combine two shapes. The Smooth versions round where they
  meet, by the amount in Blend.
- **Repeat** copies a shape on a grid. Copies cost almost nothing, however many there are. Each must
  fit in its cell. Turn off Check neighbors for a shape centered in its cell, which makes it up to 8
  times faster.
- **Mirror** adds a shape's mirror image, at no extra cost. It only uses the part of the shape on the positive
  side of the axis, so move the shape there first.
- **Twist** and **Bend** warp a shape. Strong warps are slow. Set Reach to how far the shape extends
  from the axis.
- **Displace** pushes the surface in or out by an amount, often from a noise or an Expression.
- **Noise**, **Cells** and **Warp** work in the shape graph too, sampled at the point being
  evaluated. Feed one to Displace's Amount. See Noise below.
- **Rock Detail** adds lumps to a shape's surface, finer with each layer. It stays fast, because it
  never needs a Steepness.
- **Set Material** gives a shape a material.
- **Expression** is a shape written as code. See below.

The [node reference](node-reference.md) has every node with all of its inputs.

### Holes, speckles and slowness

The renderer steps along each ray by the distance the field reports. A field that reports more than
the true distance makes it step through the surface, which shows as holes and speckles. One that
reports much less makes it take many small steps.

- An **Expression** node may report too much. Raise its **Distance scale** until the holes go away.
- **Displace** works out how fast its Amount can change when the Amount is built from Noise, Cells,
  Warp, Position, Value, Math, Combine XYZ, Separate XYZ and Expression nodes. It then ignores
  Steepness, and is safe and fast. Far from the surface it takes full steps.
- Some Amounts have no worked-out rate. Displace then says so and uses **Steepness**: raise it until
  the holes go away. These are:
  - in an Expression: functions that jump or get infinitely steep, like `floor`, `fract`, `step`,
    `sign`, `%`, `mod`, `sqrt`, `log`, `tan`, `pow`, `normalize` and `atan2`, a division by a
    changing value, a `select` whose condition changes, and a shape called at a point
  - the Math node's Power and Modulo of a changing value
  - a noise whose settings change from point to point
- `asin` and `acos` have a rate only while their argument stays inside -1..1 by a margin, and
  `smoothstep` only with constant, different edges. A product such as `sin(p.x) * sin(p.y)` counts
  each side's rate in full, which gives 2, where the true rate is about 1.41.
- Noise in the shape graph runs at every step of every ray, so a scene with it renders several
  times slower than one without. A lower Scale, less Detail and a smaller amount all help. Noise
  in a material costs little.
- Keep large constants away from a changing value, as in `p.x + 100000.0`. The GPU's numbers have
  about 7 digits, so the result moves in small steps instead of smoothly, and the steps can show as
  speckles that no rate accounts for.
- All the other nodes report a distance that's safe, as long as their inputs do.
- A shape node warns when an input other than Displace's Amount gets a value that changes from
  point to point, such as a Sphere's Radius from a noise. Its shape may then show holes.
- The debug view **Distance slope** shows how close a field is to ideal, and **Steps** shows where
  the time goes.

### Groups

A group is a set of nodes used as one node. All its instances share one definition.

- Ctrl+G makes a group from the selection. Tab opens its definition and Tab again leaves it.
- Output nodes can't go inside a group, so leave them out of the selection.
- A definition keeps its own Input and Output nodes: they can't be deleted, replaced or duplicated.
- Inside a definition, the **Group** panel adds and removes the group's sockets. Right-click a
  setting to expose it on the group.
- Each instance keeps its own values for the group's inputs and exposed settings. Everything else
  follows the definition.
- The Add menu lists the groups saved in the file.

## Materials

- A material is a shader graph that ends in **Material Output**. The **Materials** panel in the
  Shader Graph editor adds, duplicates, renames and removes materials, and picks which one the
  editor shows.
- **Set Material** picks a material by name in the Node panel. A shape without one uses the first
  material.
- **Principled Surface** covers most surfaces. **Emission** only gives off light. **Mix Surface**
  blends two surfaces.
- **Subsurface** on a Principled Surface makes light scatter under the surface, as in wax, jade or
  skin: the lit side bleeds softly into the shadow, and thin parts glow. It is the share of the
  diffuse reflection that does this, from 0 to 1. **Subsurface radius** is how far light travels
  between scatterings, in scene units, for each of red, green and blue. The Base color is the color
  the scattered light has.
  - Unequal radii make the scattered light change color with depth: a larger red radius gives the
    red glow at the edge of a shadow that skin has. Path Trace picks one channel for each walk, so
    unequal radii add some color noise that goes away with more samples.
  - Path Trace simulates it by walking light through the inside of the shape. A larger radius is
    softer, and slower where the shape is thick compared to it. A radius much smaller than the
    shape looks like plain diffuse.
  - Preview can't see the inside, so it only wraps the sunlight a little past the shadow's edge.
  - A scene with no Subsurface above 0 pays nothing for it. The first time the weight rises above 0,
    or is linked, the shaders are built again.
  - Light is scattered once on the way in and once on the way out, with no refraction, so an
    object doesn't gain a glassy sheen.
- **Noise** and the other noise nodes (below) use the local position, which is measured in the space
  of the Set Material node. With Set Material before a Transform, the texture moves with the shape.
- Where two shapes join, each part keeps its own material, and the faces of a cut take the material
  of the shape that cut them.

### Bumps

- **Bump** makes a surface look bumpy without changing the shape. Link a noise to its Height and
  its Normal output to Principled Surface's Normal.
  - **Distance** is how far one unit of Height would move the surface. Larger is bumpier.
  - **Strength** blends from the plain surface at 0 to the full bump at 1. **Invert** makes dents.
  - Link one Bump's Normal into another's to stack two bumps.
- **Gradient** gives the slope of a value: which way it grows, and how fast per unit. Use it for
  effects that depend on slope, such as color on the steep sides of a noise.
- Both take the exact slope of whatever feeds them: every noise, Math, Combine and Separate XYZ,
  Geometry and Expression node.
  - Other settings that change from point to point, such as a noise's Roughness linked to another
    noise, are treated as constant. The node says so.
- A bump follows the shape, through Transform, Twist and Bend, when its noise uses the local
  position. Where the local position jumps, as at the edges of a Repeat's cells, the bump drops to
  the plain surface along a line about a pixel wide.
- Bumps only change shading. Shadows and the outline stay those of the real surface, so a very
  strong bump looks flat at grazing angles.

## Noise

| Node | Graphs | |
|---|---|---|
| Noise | both | Gradient, Value, Simplex or Wavelet noise, in layers: Smooth, Ridged (sharp crests) or Turbulence (sharp creases) |
| Cells | both | distances to scattered points: round bumps, cracked mud, or cell edges |
| Warp | both | moves a point by a smooth random amount; feed it to another noise's Vector |
| Gabor Noise | materials | wave trains, for stripes, grain and brushed patterns |
| Spot Noise | materials | soft round spots of random strength |
| Eroded Noise | materials | layered noise whose finer layers fade on steep slopes |

- Every noise is from 0 to 1. Scale sets how many features fit in a unit; Detail adds finer layers.
- Displace needs no Steepness for a noise; see Holes, speckles and slowness. A high Scale or
  Detail makes the noise steeper, which slows rendering near the surface.
- A file saved with a hand-set Steepness now uses the worked-out value instead. That's always safe,
  but it can be slower than a Steepness that was tuned low by eye.

## Expressions

An Expression node's script is a list of `let` lines followed by the result:

```
let q = p * 5.0;
let wave = dot(sin(q), cos(q.yzx)) / 5.0;
max(abs(wave) - 0.05, length(p) - 1.25)
```

- **Inputs:** add them in the Node panel, with a name and a type. The script reads them by name. The
  output's type is set there too.
- **Variables in the implicit graph:** `p` is the point. A shape input `s` is a function: `s(p)` is
  its distance at `p`, and `s(p + vec3(1, 0, 0))` at another point.
- **Variables in the shader graph:** `P` is the point in world space, `Plocal` the point in the
  space of the Set Material node, `N` the normal and `V` the direction to the camera.
- **Types:** numbers, vectors of 2 to 4 numbers, and true or false. A number next to a vector counts
  for all its components.
- **Operators:** `+ - * / %`, comparisons, `&&`, `||` and `!`.
- **Swizzles:** `v.xyz`, `v.zyx` and `c.rgb`, up to 4 components.
- **Functions:** `sin cos tan asin acos atan atan2`, `abs sign floor ceil fract mod`,
  `min max clamp mix step smoothstep`, `pow sqrt exp log radians degrees`,
  `length distance dot cross normalize`, `select(if false, if true, condition)`, `any all`, and
  `vec2 vec3 vec4` to make vectors.
- **Comments** start with `//`.
- Dividing by zero in `%`, and bad arguments of `sqrt`, `log`, `pow`, `asin`, `acos` or `normalize`,
  give a safe value rather than an error. A plain `/` by zero doesn't.

## Rendering

| Mode | |
|---|---|
| Preview | Direct sunlight, sky light and ambient occlusion. Fast. |
| Path Trace | Light that bounces, reflections of the scene and emissive surfaces. It shows the preview while you move the view or edit. |

- **Resolution:** Half traces half the canvas's width and height, a quarter of the pixels, and
  stretches the image to fill the canvas. Each sample takes about a quarter of the time, so the
  image sharpens faster and is softer. The Stats panel says what size is traced.

- The image gets sharper until it has the number of samples set in the panel, and then rendering
  stops.
- **Max Bounces:** 1 is direct light only.
- **Clamp Indirect** removes bright specks, and darkens the image a little.
- **Use Blue** makes the noise blue, so it has fewer clumps and the denoiser does better. **Blue Method** picks how. Hierarchical (the default) gives each pixel a block of one shared sequence along a shuffled Z-order curve, and is blue only once the pixel has all of the Path Trace Samples. Rotation gives every pixel the same random numbers, shifted by a blue noise tile, so a render with few samples shows a pattern.
- **Denoise** removes the remaining noise at the end.
- **Exposure** is in stops. **Tonemap** picks how bright colors are brought into the display's range.
- **Debug View** shows a diagnostic image, always with the preview.
- A scene lit only by emissive surfaces is nearly black in Preview mode, which only knows the sun
  and the sky. Small emissive surfaces are noisy in Path Trace mode, because rays have to hit them by
  chance. Large ones work well.
- If the shader doesn't compile, the render keeps showing the last version that did.

The **Stats** panel shows the progress, the GPU time and what the shape costs.

## Keys

| | |
|---|---|
| Ctrl+N | New |
| Ctrl+O | Open |
| Ctrl+S | Save |
| Ctrl+Shift+S | Save As |
| Ctrl+Z | Undo |
| Ctrl+Shift+Z, Ctrl+Y | Redo |

The graph keys are under [Working with nodes](#working-with-nodes).
