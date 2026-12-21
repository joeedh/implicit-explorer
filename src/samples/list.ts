/** A sample file that comes with the app, in samples/. */
export interface Sample {
  /** The file's name, without the extension. */
  name: string;
  title: string;
  description: string;
}

export const SAMPLES: readonly Sample[] = [
  { name: "blend", title: "Blend", description: "Smooth unions, intersections and subtractions" },
  { name: "tower", title: "Tower", description: "Twist and bend" },
  { name: "colonnade", title: "Colonnade", description: "A marble temple at real size, in metres, with subsurface scattering" },
  { name: "gyroid", title: "Gyroid", description: "A shell made by an expression" },
  { name: "fractal", title: "Candy Fractal", description: "A rainbow Menger sponge with three levels of recursive tunnels" },
  { name: "materials", title: "Materials", description: "Metals, noise and mixed surfaces" },
  { name: "room", title: "Room", description: "Path traced light from a glowing ceiling" },
  { name: "subsurface", title: "Subsurface", description: "Wax, jade and a thin sheet of skin, lit through by the sun" },
  { name: "elf", title: "Elf", description: "A bust in metres, with skin that scatters light: the ears glow against the sun" },
  { name: "groups", title: "Groups", description: "One group, used three times with different settings" },
  { name: "terrain", title: "Terrain", description: "Hills from ridged and smooth noise" },
  { name: "rocks", title: "Rocks", description: "Rock Detail on boulders, and cracked mud from Cells" },
  { name: "patterns", title: "Noise patterns", description: "Gabor, spot, eroded, cell, wavelet and warped noise in materials" },
  { name: "bumps", title: "Bumps", description: "Bump maps from noise, on a twisted shape and on repeated tiles" },
];
