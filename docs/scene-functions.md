# Scene language functions

Generated from the node classes. Don't edit it; run `UPDATE_GOLDEN=1 npx vitest run tests/scene_lang.test.ts`.
The language itself is described in [scene-language.md](scene-language.md).

Arguments go in the order shown, or by name. One without a default is required, and one with a `?` does something
of its own when it's left out. A setting can't change over space.

## Building and combining

### union

`union(a, b, ...)`

Combines any number of shapes into one. A loop can be an argument: union(for i in range(5): post.at([i, 0, 0]))

### join

`join(a, b, ..., blend = 0.25)`

Combines shapes one after another, blending them together where they meet. Blend is the size of the rounded region

### field

`field(lipschitz = 1) { distance }`

A shape from a distance function written by hand: the distance from p to the surface, negative inside. Lipschitz is the most the result can change per unit of distance; raise it if the shape has holes. Another shape's distance at a point is shape(point)

### rotate

`rotate(shape, [x, y, z])`

Turns a shape by degrees about X, then Y, then Z

### scale

`scale(shape, factor)`

Scales a shape by a number, or by a vector with a factor for each axis

### range

`range(count) or range(from, to, step = 1)`

Numbers to loop over: 0 up to count - 1, or from up to but not including to

### rand

`rand(seed) or rand(seed, low, high)`

A random number that's always the same for the same seed, from 0 to 1 or from low to high

### select

`select(ifFalse, ifTrue, condition)`

One of two values, by a condition. Between numbers or vectors the condition can change over space; otherwise it has to be known while compiling. The order is the same as in Expression scripts

## Shapes

### sphere

`sphere(radius = 1)`

A sphere centered on the origin. Move it with a Transform node.

- `radius`: Distance from the center to the surface

### box

`box(size = [1, 1, 1], rounding = 0)`

A box centered on the origin, with optionally rounded edges

- `size`: Distance from the center to each face, per axis
- `rounding`: Radius of the rounded edges; 0 gives sharp edges

### torus

`torus(major = 1, minor = 0.25)`

A ring lying in the XZ plane, centered on the origin

- `major`: Distance from the center to the middle of the tube
- `minor`: Radius of the tube

### cylinder

`cylinder(radius = 0.5, height = 1, rounding = 0)`

An upright cylinder along the Y axis, centered on the origin, with optionally rounded edges

- `radius`: Radius of the cylinder
- `height`: Distance from the center to each flat end
- `rounding`: Radius of the rounded edges; 0 gives sharp edges

### capsule

`capsule(height = 0.5, radius = 0.5)`

A cylinder with round ends, along the Y axis and centered on the origin

- `height`: Distance from the center to the middle of each round end
- `radius`: Radius of the capsule

### plane

`plane(offset = 0, normal = [0, 1, 0])`

An endless flat ground: everything below the plane is solid

- `offset`: How far the plane sits from the origin, along Up
- `normal`: The direction the plane faces. A zero vector faces +Y

### intersect

`intersect(a, b)`

Keeps only the part where two shapes overlap

- `a`: First shape
- `b`: Second shape

### subtract

`subtract(a, b)`

Cuts shape B out of shape A. The cut faces take B's material

- `a`: The shape to cut into
- `b`: The shape to cut away

### clip

`clip(a, b, blend = 0.25)`

Keeps the part where two shapes overlap, with rounded edges where their surfaces cross

- `a`: First shape
- `b`: Second shape
- `blend`: Size of the rounded region where the shapes meet

### cut

`cut(a, b, blend = 0.25)`

Cuts shape B out of shape A, rounding the edges of the cut

- `a`: The shape to cut into
- `b`: The shape to cut away
- `blend`: Size of the rounded region where the shapes meet

### at

`at(shape, translate = [0, 0, 0], rotate = [0, 0, 0], scale = [1, 1, 1])`

Moves, rotates and scales a shape

- `shape`: The shape to transform
- `translate`: Where the shape's origin moves to
- `rotate` (setting): Rotation in degrees about X, then Y, then Z
- `scale` (setting): Scale per axis. Unequal scales make the distance an underestimate, which slows rendering

### repeat

`repeat(shape, spacing = [2, 0, 2], count = [0, 0, 0], neighbors = true)`

Repeats a shape on a grid. Each copy should fit inside its own cell, or copies get cut off

- `shape`: The shape to repeat; the copy at the origin is the original
- `spacing` (setting): Distance between copies along each axis. 0 doesn't repeat along that axis
- `count` (setting): How many copies on each side of the original, per axis. 0 repeats without end
- `neighbors` (setting): Also look at the neighboring cells, which gives correct results for shapes that aren't centered in their cell. Costs up to 8 evaluations of the shape; turn it off only for shapes centered in their cell

### mirror

`mirror(shape, axis = "x")`

Adds a shape's mirror image, for the cost of the shape alone. The part on the negative side of the mirror is replaced

- `shape`: The shape to mirror. Only its part on the positive side of the axis is used
- `axis` (setting): The axis to mirror along. The mirror goes through the origin, at a right angle to it. One of `"x"`, `"y"`, `"z"`

### twist

`twist(shape, angle = 45, reach = 3)`

Twists a shape around the Y axis. Strong twists slow rendering down

- `shape`: The shape to twist
- `angle`: How far the shape turns for each unit along Y
- `reach` (setting): How far the shape extends from the Y axis. Smaller renders faster away from the shape; too small cuts parts of the shape off

### bend

`bend(shape, angle = 20, reach = 3)`

Bends a shape along the X axis, curling it in the XY plane. Strong bends slow rendering down

- `shape`: The shape to bend
- `angle`: How far the shape curls for each unit along X
- `reach` (setting): How far the shape extends from the Z axis. Smaller renders faster away from the shape; too small cuts parts of the shape off

### paint

`paint(shape, material)`

Gives a shape a material. Texture coordinates for the material are taken in this node's space.

- `shape`: The shape to give the material
- `material` (setting): The material's id. Pick it by name in the Node panel. 0 is the first material

### displace

`displace(shape, amount = 0, steepness = 1)`

Pushes a shape's surface in or out by an amount, often a noise or an Expression of Position. Positive amounts shrink the shape, negative ones grow it

- `shape`: The shape to displace
- `amount`: How far to move the surface at this point
- `steepness` (setting): Only used when the app can't work out how fast Amount changes, as for an Expression: then set it to the most Amount changes per unit of distance. Too low a value makes holes and speckles; too high a value only slows rendering

### rockDetail

`rockDetail(shape, scale = 4, octaves = 4, size = 0.8, band = 0.1, smoothness = 0.3)`

Adds rocky lumps to a shape's surface, finer with each layer. Unlike Displace with a noise, the result stays a true distance, so it renders as fast as the shape itself

- `shape`: The shape to add detail to
- `scale` (setting): How many lumps of the first layer fit in one unit of distance
- `octaves` (setting): How many layers of finer lumps to add, from 1 to 8. Each one halves the size
- `size` (setting): How large the lumps are, from 0 to 1, as a share of the largest size that keeps them separate
- `band` (setting): How far from the surface lumps reach, in units of the layer's cell size
- `smoothness` (setting): How softly the lumps blend into the surface, in units of the layer's cell size

## Materials

### principled

`principled(baseColor = [0.8, 0.8, 0.8], roughness = 0.5, metallic = 0, specular = 0.5, subsurface = 0, subsurfaceRadius = [0.2, 0.2, 0.2], emission = [0, 0, 0], emissionStrength = 1, normal?)`

A physically based surface: plastics, stone, metals and anything between

- `baseColor`: The surface's color. For a metal, the color of its reflections
- `roughness`: 0 is a mirror, 1 is fully matte
- `metallic`: 0 is a non-metal such as plastic, 1 is a metal
- `specular`: How much a non-metal reflects when seen head-on, from 0 to 1. 0.5 is 4%, which suits most materials
- `subsurface`: How much of the diffuse reflection scatters under the surface before it leaves, as in wax, skin or marble, from 0 to 1. Soft light bleeds past shadow edges. The path tracer simulates it through the shape's inside; the preview only softens the shading. The base color is the color the scattered light has after many scatterings
- `subsurfaceRadius`: How far light travels under the surface between scatterings, on average, in scene units. Larger is softer and more translucent. A different value for each of red, green and blue makes the scattered light shift color with depth, as in skin, where red travels furthest. Has an effect only where Subsurface is above 0, and only in the path tracer
- `emission`: The color of the light the surface gives off
- `emissionStrength`: Multiplies the emission color. Can be above 1
- `normal`: The direction to shade with, such as a Bump node's. Unlinked, it's the surface's own normal

### emission

`emission(color = [1, 1, 1], strength = 1)`

A surface that only gives off light and reflects none

- `color`: The color of the light
- `strength`: Multiplies the color. Can be above 1

### mixSurface

`mixSurface(a, b, factor = 0.5)`

Blends two surfaces by blending each of their settings

- `a`: The surface at factor 0
- `b`: The surface at factor 1
- `factor`: 0 gives A, 1 gives B, and values between blend them

### color

`color(value = [0.8, 0.8, 0.8])`

A color you set, for feeding several inputs at once

- `value` (setting): The color this node outputs

### gabor

`gabor(vector?, scale = 4, frequency = 2, direction = [0, 0, 0], bandwidth = 1, impulses = 4)`

Noise made of short wave trains, for stripes, grain and brushed patterns. Materials only

- `vector`: Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated
- `scale`: How many features fit in one unit of distance
- `frequency`: How many waves fit in one cell, from 0 to 16
- `direction`: Which way the waves run. Zero makes each spot pick its own direction
- `bandwidth`: How quickly each wave train fades, from 0.05 to 4. Higher is shorter
- `impulses`: How many random spots each cell holds, from 1 to 16. More is smoother and slower

### spot

`spot(vector?, scale = 4, impulses = 4)`

Noise made of soft round spots of random strength, scattered in space. Materials only

- `vector`: Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated
- `scale`: How many features fit in one unit of distance
- `impulses`: How many random spots each cell holds, from 1 to 16. More is smoother and slower

### eroded

`eroded(vector?, scale = 3, detail = 2, roughness = 0.5, lacunarity = 2, erosion = 1)`

Layered noise whose finer layers fade on steep slopes, like weathered terrain. Materials only

- `vector`: Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated
- `scale`: How many features fit in one unit of distance
- `detail`: How many layers of finer noise to add, from 1 to 8
- `roughness`: How strong each finer layer is next to the one before, from 0 to 1
- `lacunarity`: How much finer each layer is than the one before, from 1 to 8
- `erosion`: How strongly slopes smooth out the finer layers, from 0 to 16

### bump

`bump(height = 0, distance = 0.05, strength = 1, normal?, invert = false)`

Makes a surface look bumpy by tilting its normal along the slopes of a height, such as a noise. The shape itself doesn't change

- `height`: How far each point would stand out, in units of Distance
- `distance`: How far one unit of Height would move the surface, in world units. Larger is bumpier
- `strength`: Blends from the plain normal at 0 to the full bump at 1
- `normal`: The normal to tilt, such as another Bump's, to stack bumps. Unlinked, it's the surface's own normal
- `invert` (setting): Treats the height as a depth, so high values become dents instead of bumps

### gradient

`gradient(value = 0)`

Which way a value grows fastest at each point, and how fast: its slope, in world space

- `value`: The value to take the slope of, such as a noise

## In shapes and materials

### noise

`noise(vector?, scale = 5, detail = 2, roughness = 0.5, lacunarity = 2, kind = "gradient", style = "smooth")`

A random pattern that varies smoothly in space, from 0 to 1

- `vector`: Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated
- `scale`: How many features fit in one unit of distance
- `detail`: How many layers of finer noise to add, from 1 to 8
- `roughness`: How strong each finer layer is next to the one before, from 0 to 1
- `lacunarity`: How much finer each layer is than the one before, from 1 to 8
- `kind` (setting): Gradient noise looks natural. Value noise is blockier, with stronger contrast. Simplex is like Gradient, faster, with fewer straight lines. Wavelet keeps each layer to one size of feature, so fine layers don't blur. One of `"gradient"`, `"value"`, `"simplex"`, `"wavelet"`
- `style` (setting): How the layers add up. Smooth sums them. Ridged makes sharp crests where the noise crosses its middle, as in mountain ranges. Turbulence makes sharp creases there instead, as in billowing smoke. One of `"smooth"`, `"ridged"`, `"turbulence"`

### cells

`cells(vector?, scale = 5, randomness = 1, kind = "nearest")`

Distances to random points scattered in space, which form cells like stones, scales or foam

- `vector`: Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated
- `scale`: How many features fit in one unit of distance
- `randomness`: How far the points stray from a regular grid, from 0 to 1
- `kind` (setting): Nearest is the distance to the nearest point, round bumps. Second nearest is to the next one, which looks like cracked mud. Edges is their difference, 0 on the borders between cells. One of `"nearest"`, `"secondNearest"`, `"edges"`

Outputs: `.distance` (The distance the Kind picks, in cells, from 0 to 1), `.cell` (A random number from 0 to 1 for the nearest point's cell. It jumps at cell borders).

### warp

`warp(vector?, strength = 0.25, scale = 2, detail = 2)`

Moves a point by a smooth random amount. Feed the result to another noise's Vector to make swirls and folds

- `vector`: Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated
- `strength`: How far the point moves at most
- `scale`: How many features fit in one unit of distance
- `detail`: How many layers of finer movement, from 1 to 8

### value

`value(value = 1)`

A number you set, for feeding several inputs at once

- `value` (setting): The number this node outputs

### math

`math(a = 0, b = 0, op = "add")`

Combines two numbers

- `a`: First number
- `b`: Second number
- `op` (setting): How A and B combine. Divide by zero gives a very large number; Modulo is floored, so it is never negative for a positive B. One of `"add"`, `"subtract"`, `"multiply"`, `"divide"`, `"power"`, `"minimum"`, `"maximum"`, `"modulo"`

### compose

`compose(x = 0, y = 0, z = 0)`

Builds a vector from three numbers

- `x`: The X component
- `y`: The Y component
- `z`: The Z component

### split

`split(vector = [0, 0, 0])`

Splits a vector into its three components

- `vector`: The vector to split

Outputs: `.x` (The X component), `.y` (The Y component), `.z` (The Z component).

## Math

For constants and fields alike, with the rules of Expression scripts. Angles are in radians.

- `sin(x)`
- `cos(x)`
- `tan(x)`
- `asin(x)`
- `acos(x)`
- `atan(x)`
- `atan2(y, x)`
- `abs(x)`
- `sign(x)`
- `floor(x)`
- `ceil(x)`
- `fract(x)`
- `exp(x)`
- `log(x)`
- `sqrt(x)`
- `radians(x)`
- `degrees(x)`
- `min(a, b)`
- `max(a, b)`
- `mod(x, y)`
- `pow(x, y)`
- `step(edge, x)`
- `clamp(x, lo, hi)`
- `mix(a, b, t)`
- `smoothstep(e0, e1, x)`
- `length(v)`
- `distance(a, b)`
- `dot(a, b)`
- `cross(a, b)`
- `normalize(v)`
- `vec2(x, y)`
- `vec3(x, y, z)`
- `vec4(x, y, z, w)`
- `any(condition)`
- `all(condition)`

## Render settings

What `render { }` takes, with the defaults.

- `mode: "preview"`, one of "preview", "pathTrace"
- `resolution: "full"`, one of "full", "half"
- `previewSamples: 32`
- `targetSamples: 256`
- `maxBounces: 4`
- `clampIndirect: 0`
- `useBlue: false`
- `blueMethod: "hierarchical"`, one of "rotation", "hierarchical"
- `denoise: true`
- `exposure: 0`
- `tonemap: "agx"`, one of "agx", "aces", "none"
- `sunDirection: [0.45, 0.8, 0.35]`
- `sunColor: [1, 0.95, 0.88]`
- `sunStrength: 3`
- `sunAngle: 1`
- `skyColor: [0.45, 0.6, 0.85]`
- `skyStrength: 1`
- `aoStrength: 1`
- `homeTarget: [0, 0, 0]`
- `homeDistance: 6`
- `homeYaw: -40`
- `homePitch: 15`
- `debugView: "none"`, one of "none", "steps", "normals", "material", "albedo", "depth", "slope"
