# Node reference

Generated from the node classes. Don't edit it; run `UPDATE_GOLDEN=1 npx vitest run tests/node_reference.test.ts`.

## Implicit nodes

These build the shape, in the Implicit Graph editor.

### Sphere

A sphere centered on the origin. Move it with a Transform node.

| Input | Kind | Default | What it does |
|---|---|---|---|
| Radius | number | 1 | Distance from the center to the surface |

Output: Shape (shape).

### Box

A box centered on the origin, with optionally rounded edges

| Input | Kind | Default | What it does |
|---|---|---|---|
| Half size | vector | 1, 1, 1 | Distance from the center to each face, per axis |
| Rounding | number | 0 | Radius of the rounded edges; 0 gives sharp edges |

Output: Shape (shape).

### Torus

A ring lying in the XZ plane, centered on the origin

| Input | Kind | Default | What it does |
|---|---|---|---|
| Ring radius | number | 1 | Distance from the center to the middle of the tube |
| Tube radius | number | 0.25 | Radius of the tube |

Output: Shape (shape).

### Cylinder

An upright cylinder along the Y axis, centered on the origin, with optionally rounded edges

| Input | Kind | Default | What it does |
|---|---|---|---|
| Radius | number | 0.5 | Radius of the cylinder |
| Half height | number | 1 | Distance from the center to each flat end |
| Rounding | number | 0 | Radius of the rounded edges; 0 gives sharp edges |

Output: Shape (shape).

### Capsule

A cylinder with round ends, along the Y axis and centered on the origin

| Input | Kind | Default | What it does |
|---|---|---|---|
| Half height | number | 0.5 | Distance from the center to the middle of each round end |
| Radius | number | 0.5 | Radius of the capsule |

Output: Shape (shape).

### Plane

An endless flat ground: everything below the plane is solid

| Input | Kind | Default | What it does |
|---|---|---|---|
| Up | vector | 0, 1, 0 | The direction the plane faces. A zero vector faces +Y |
| Offset | number | 0 | How far the plane sits from the origin, along Up |

Output: Shape (shape).

### Union

Combines two shapes into one

| Input | Kind | Default | What it does |
|---|---|---|---|
| A | shape |  | First shape |
| B | shape |  | Second shape |

Output: Shape (shape).

### Intersect

Keeps only the part where two shapes overlap

| Input | Kind | Default | What it does |
|---|---|---|---|
| A | shape |  | First shape |
| B | shape |  | Second shape |

Output: Shape (shape).

### Subtract

Cuts shape B out of shape A. The cut faces take B's material

| Input | Kind | Default | What it does |
|---|---|---|---|
| A | shape |  | The shape to cut into |
| B | shape |  | The shape to cut away |

Output: Shape (shape).

### Smooth Union

Combines two shapes, blending them together where they meet

| Input | Kind | Default | What it does |
|---|---|---|---|
| A | shape |  | First shape |
| B | shape |  | Second shape |
| Blend | number | 0.25 | Size of the rounded region where the shapes meet |

Output: Shape (shape).

### Smooth Intersect

Keeps the part where two shapes overlap, with rounded edges where their surfaces cross

| Input | Kind | Default | What it does |
|---|---|---|---|
| A | shape |  | First shape |
| B | shape |  | Second shape |
| Blend | number | 0.25 | Size of the rounded region where the shapes meet |

Output: Shape (shape).

### Smooth Subtract

Cuts shape B out of shape A, rounding the edges of the cut

| Input | Kind | Default | What it does |
|---|---|---|---|
| A | shape |  | The shape to cut into |
| B | shape |  | The shape to cut away |
| Blend | number | 0.25 | Size of the rounded region where the shapes meet |

Output: Shape (shape).

### Transform

Moves, rotates and scales a shape

| Input | Kind | Default | What it does |
|---|---|---|---|
| Shape | shape |  | The shape to transform |
| Translate | vector | 0, 0, 0 | Where the shape's origin moves to |
| Rotate | setting | 0, 0, 0 | Rotation in degrees about X, then Y, then Z |
| Scale | setting | 1, 1, 1 | Scale per axis. Unequal scales make the distance an underestimate, which slows rendering |

Output: Shape (shape).

### Repeat

Repeats a shape on a grid. Each copy should fit inside its own cell, or copies get cut off

| Input | Kind | Default | What it does |
|---|---|---|---|
| Shape | shape |  | The shape to repeat; the copy at the origin is the original |
| Spacing | setting | 2, 0, 2 | Distance between copies along each axis. 0 doesn't repeat along that axis |
| Copies each side | setting | 0, 0, 0 | How many copies on each side of the original, per axis. 0 repeats without end |
| Check neighbors | setting | on | Also look at the neighboring cells, which gives correct results for shapes that aren't centered in their cell. Costs up to 8 evaluations of the shape; turn it off only for shapes centered in their cell |

Output: Shape (shape).

### Mirror

Adds a shape's mirror image, for the cost of the shape alone. The part on the negative side of the mirror is replaced

| Input | Kind | Default | What it does |
|---|---|---|---|
| Shape | shape |  | The shape to mirror. Only its part on the positive side of the axis is used |
| Axis | setting: X, Y, Z | X | The axis to mirror along. The mirror goes through the origin, at a right angle to it |

Output: Shape (shape).

### Twist

Twists a shape around the Y axis. Strong twists slow rendering down

| Input | Kind | Default | What it does |
|---|---|---|---|
| Shape | shape |  | The shape to twist |
| Degrees per unit | number | 45 | How far the shape turns for each unit along Y |
| Reach | setting | 3 | How far the shape extends from the Y axis. Smaller renders faster away from the shape; too small cuts parts of the shape off |

Output: Shape (shape).

### Bend

Bends a shape along the X axis, curling it in the XY plane. Strong bends slow rendering down

| Input | Kind | Default | What it does |
|---|---|---|---|
| Shape | shape |  | The shape to bend |
| Degrees per unit | number | 20 | How far the shape curls for each unit along X |
| Reach | setting | 3 | How far the shape extends from the Z axis. Smaller renders faster away from the shape; too small cuts parts of the shape off |

Output: Shape (shape).

### Output

The shape the renderer draws. The implicit graph uses one Output node.

| Input | Kind | Default | What it does |
|---|---|---|---|
| Shape | shape |  | The final shape |

### Set Material

Gives a shape a material. Texture coordinates for the material are taken in this node's space.

| Input | Kind | Default | What it does |
|---|---|---|---|
| Shape | shape |  | The shape to give the material |
| Material | setting | 1 | The material's id. Pick it by name in the Node panel. 0 is the first material |

Output: Shape (shape).

### Position

The point being evaluated, in the space of the nodes downstream of it

Output: Position (vector).

### Displace

Pushes a shape's surface in or out by an amount, often a noise or an Expression of Position. Positive amounts shrink the shape, negative ones grow it

| Input | Kind | Default | What it does |
|---|---|---|---|
| Shape | shape |  | The shape to displace |
| Amount | number | 0 | How far to move the surface at this point |
| Steepness | setting | 1 | Only used when the app can't work out how fast Amount changes, as for an Expression: then set it to the most Amount changes per unit of distance. Too low a value makes holes and speckles; too high a value only slows rendering |

Output: Shape (shape).

### Rock Detail

Adds rocky lumps to a shape's surface, finer with each layer. Unlike Displace with a noise, the result stays a true distance, so it renders as fast as the shape itself

| Input | Kind | Default | What it does |
|---|---|---|---|
| Shape | shape |  | The shape to add detail to |
| Scale | setting | 4 | How many lumps of the first layer fit in one unit of distance |
| Layers | setting | 4 | How many layers of finer lumps to add, from 1 to 8. Each one halves the size |
| Lump size | setting | 0.8 | How large the lumps are, from 0 to 1, as a share of the largest size that keeps them separate |
| Band | setting | 0.1 | How far from the surface lumps reach, in units of the layer's cell size |
| Smoothness | setting | 0.3 | How softly the lumps blend into the surface, in units of the layer's cell size |

Output: Shape (shape).

### Expression

A shape or value written as code. The point is p; a shape input s is evaluated with s(point).

| Input | Kind | Default | What it does |
|---|---|---|---|
| Script | setting | `length(p) - 1.0` | The expression. Write lets such as `let q = p * 2.0;`, then the result. Inputs are read by name |
| Distance scale | setting | 1 | How much faster than 1 the result can change per unit of distance. Raise it if the shape renders with holes or flicker |

Output: Result (shape).

## Shader nodes

These build a material, in the Shader Graph editor.

### Material Output

The surface this material shades with. Each material uses one Material Output node.

| Input | Kind | Default | What it does |
|---|---|---|---|
| Surface | surface |  | The final surface |

### Principled Surface

A physically based surface: plastics, stone, metals and anything between

| Input | Kind | Default | What it does |
|---|---|---|---|
| Base color | color | 0.8, 0.8, 0.8 | The surface's color. For a metal, the color of its reflections |
| Roughness | number | 0.5 | 0 is a mirror, 1 is fully matte |
| Metallic | number | 0 | 0 is a non-metal such as plastic, 1 is a metal |
| Specular | number | 0.5 | How much a non-metal reflects when seen head-on, from 0 to 1. 0.5 is 4%, which suits most materials |
| Subsurface | number | 0 | How much of the diffuse reflection scatters under the surface before it leaves, as in wax, skin or marble, from 0 to 1. Soft light bleeds past shadow edges. The path tracer simulates it through the shape's inside; the preview only softens the shading. The base color is the color the scattered light has after many scatterings |
| Subsurface radius | vector | 0.2, 0.2, 0.2 | How far light travels under the surface between scatterings, on average, in scene units. Larger is softer and more translucent. A different value for each of red, green and blue makes the scattered light shift color with depth, as in skin, where red travels furthest. Has an effect only where Subsurface is above 0, and only in the path tracer |
| Emission | color | 0, 0, 0 | The color of the light the surface gives off |
| Emission strength | number | 1 | Multiplies the emission color. Can be above 1 |
| Normal | vector |  | The direction to shade with, such as a Bump node's. Unlinked, it's the surface's own normal |

Output: Surface (surface).

### Emission

A surface that only gives off light and reflects none

| Input | Kind | Default | What it does |
|---|---|---|---|
| Color | color | 1, 1, 1 | The color of the light |
| Strength | number | 1 | Multiplies the color. Can be above 1 |

Output: Surface (surface).

### Mix Surface

Blends two surfaces by blending each of their settings

| Input | Kind | Default | What it does |
|---|---|---|---|
| A | surface |  | The surface at factor 0 |
| B | surface |  | The surface at factor 1 |
| Factor | number | 0.5 | 0 gives A, 1 gives B, and values between blend them |

Output: Surface (surface).

### Geometry

Where the surface is being shaded, and which way it faces

Outputs: Position (vector), Local position (vector), Normal (vector), View (vector).

### Color

A color you set, for feeding several inputs at once

| Input | Kind | Default | What it does |
|---|---|---|---|
| Color | setting | 0.8, 0.8, 0.8 | The color this node outputs |

Output: Color (color).

### Gabor Noise

Noise made of short wave trains, for stripes, grain and brushed patterns. Materials only

| Input | Kind | Default | What it does |
|---|---|---|---|
| Vector | vector |  | Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated |
| Scale | number | 4 | How many features fit in one unit of distance |
| Frequency | number | 2 | How many waves fit in one cell, from 0 to 16 |
| Direction | vector | 0, 0, 0 | Which way the waves run. Zero makes each spot pick its own direction |
| Bandwidth | number | 1 | How quickly each wave train fades, from 0.05 to 4. Higher is shorter |
| Impulses | number | 4 | How many random spots each cell holds, from 1 to 16. More is smoother and slower |

Output: Value (number).

### Spot Noise

Noise made of soft round spots of random strength, scattered in space. Materials only

| Input | Kind | Default | What it does |
|---|---|---|---|
| Vector | vector |  | Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated |
| Scale | number | 4 | How many features fit in one unit of distance |
| Impulses | number | 4 | How many random spots each cell holds, from 1 to 16. More is smoother and slower |

Output: Value (number).

### Eroded Noise

Layered noise whose finer layers fade on steep slopes, like weathered terrain. Materials only

| Input | Kind | Default | What it does |
|---|---|---|---|
| Vector | vector |  | Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated |
| Scale | number | 3 | How many features fit in one unit of distance |
| Detail | number | 2 | How many layers of finer noise to add, from 1 to 8 |
| Roughness | number | 0.5 | How strong each finer layer is next to the one before, from 0 to 1 |
| Lacunarity | number | 2 | How much finer each layer is than the one before, from 1 to 8 |
| Erosion | number | 1 | How strongly slopes smooth out the finer layers, from 0 to 16 |

Output: Value (number).

### Bump

Makes a surface look bumpy by tilting its normal along the slopes of a height, such as a noise. The shape itself doesn't change

| Input | Kind | Default | What it does |
|---|---|---|---|
| Height | number | 0 | How far each point would stand out, in units of Distance |
| Distance | number | 0.05 | How far one unit of Height would move the surface, in world units. Larger is bumpier |
| Strength | number | 1 | Blends from the plain normal at 0 to the full bump at 1 |
| Normal | vector |  | The normal to tilt, such as another Bump's, to stack bumps. Unlinked, it's the surface's own normal |
| Invert | setting | off | Treats the height as a depth, so high values become dents instead of bumps |

Output: Normal (vector).

### Gradient

Which way a value grows fastest at each point, and how fast: its slope, in world space

| Input | Kind | Default | What it does |
|---|---|---|---|
| Value | number | 0 | The value to take the slope of, such as a noise |

Output: Gradient (vector).

### Expression

A value written as code. Shading inputs are P, Plocal, N and V.

| Input | Kind | Default | What it does |
|---|---|---|---|
| Script | setting | `N * 0.5 + 0.5` | The expression. Write lets such as `let q = p * 2.0;`, then the result. Inputs are read by name |

Output: Result (color).

## Nodes in both graphs

Numbers and vectors, the same in either graph.

### Value

A number you set, for feeding several inputs at once

| Input | Kind | Default | What it does |
|---|---|---|---|
| Value | setting | 1 | The number this node outputs |

Output: Value (number).

### Math

Combines two numbers

| Input | Kind | Default | What it does |
|---|---|---|---|
| A | number | 0 | First number |
| B | number | 0 | Second number |
| Operation | setting: Add, Subtract, Multiply, Divide, Power, Minimum, Maximum, Modulo | Add | How A and B combine. Divide by zero gives a very large number; Modulo is floored, so it is never negative for a positive B |

Output: Value (number).

### Combine XYZ

Builds a vector from three numbers

| Input | Kind | Default | What it does |
|---|---|---|---|
| X | number | 0 | The X component |
| Y | number | 0 | The Y component |
| Z | number | 0 | The Z component |

Output: Vector (vector).

### Separate XYZ

Splits a vector into its three components

| Input | Kind | Default | What it does |
|---|---|---|---|
| Vector | vector | 0, 0, 0 | The vector to split |

Outputs: X (number), Y (number), Z (number).

### Noise

A random pattern that varies smoothly in space, from 0 to 1

| Input | Kind | Default | What it does |
|---|---|---|---|
| Vector | vector |  | Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated |
| Scale | number | 5 | How many features fit in one unit of distance |
| Detail | number | 2 | How many layers of finer noise to add, from 1 to 8 |
| Roughness | number | 0.5 | How strong each finer layer is next to the one before, from 0 to 1 |
| Lacunarity | number | 2 | How much finer each layer is than the one before, from 1 to 8 |
| Kind | setting: Gradient, Value, Simplex, Wavelet | Gradient | Gradient noise looks natural. Value noise is blockier, with stronger contrast. Simplex is like Gradient, faster, with fewer straight lines. Wavelet keeps each layer to one size of feature, so fine layers don't blur |
| Style | setting: Smooth, Ridged, Turbulence | Smooth | How the layers add up. Smooth sums them. Ridged makes sharp crests where the noise crosses its middle, as in mountain ranges. Turbulence makes sharp creases there instead, as in billowing smoke |

Output: Value (number).

### Cells

Distances to random points scattered in space, which form cells like stones, scales or foam

| Input | Kind | Default | What it does |
|---|---|---|---|
| Vector | vector |  | Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated |
| Scale | number | 5 | How many features fit in one unit of distance |
| Randomness | number | 1 | How far the points stray from a regular grid, from 0 to 1 |
| Kind | setting: Nearest, Second nearest, Edges | Nearest | Nearest is the distance to the nearest point, round bumps. Second nearest is to the next one, which looks like cracked mud. Edges is their difference, 0 on the borders between cells |

Outputs: Distance (number), Cell value (number).

### Warp

Moves a point by a smooth random amount. Feed the result to another noise's Vector to make swirls and folds

| Input | Kind | Default | What it does |
|---|---|---|---|
| Vector | vector |  | Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated |
| Strength | number | 0.25 | How far the point moves at most |
| Scale | number | 2 | How many features fit in one unit of distance |
| Detail | number | 2 | How many layers of finer movement, from 1 to 8 |

Output: Vector (vector).
