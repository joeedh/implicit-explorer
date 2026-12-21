/** Hand-written scenes for the path tracer's checks. They use the codegen's own prelude. */
import { K } from "./gpu.mjs";

const pre = (subsurface) => `${K.prelude(true, false, subsurface)}
fn bx(p: vec3f, b: vec3f) -> f32 {
  let q = abs(p) - b;
  return length(max(q, vec3f(0.0))) + min(max(q.x, max(q.y, q.z)), 0.0);
}
fn as_mat(d: f32, id: u32, p: vec3f) -> SdfHit {
  return SdfHit(d, d, id, p);
}
`;

/**
 * A scene from an expression for sdf_root's result and one for the surface. Set subsurface to
 * compile in the path kernel's random walk, as a scene with a subsurface weight above 0 does.
 */
export function scene(sdf, surface, subsurface = false) {
  return `${pre(subsurface)}fn sdf_root(p: vec3f) -> SdfHit { ${sdf.includes("return") ? sdf : `return ${sdf};`} }
fn eval_material(id: u32, si: ShadeInput) -> Surface { ${surface.includes("return") ? surface : `return ${surface};`} }
`;
}

const dist = (d) => `sdf_hit(${d}, p)`;
export const PLANE = dist("p.y");
export const SPHERE = dist("length(p) - 1.0");
export const FLOOR_AND_BALL = dist("min(p.y + 1.0, length(p) - 1.0)");
/** The inside of a box 8 units wide. */
export const INSIDE = dist("-bx(p, vec3f(4.0))");
/** The same, with walls of a thickness. */
export const shell = (t) => dist(`max(bx(p, vec3f(${4 + t})), -bx(p, vec3f(4.0)))`);
export const TWIST = `let a = radians(120.0) * p.y; let c = cos(a); let s = sin(a);
  let q = vec3f(c * p.x - s * p.z, p.y, s * p.x + c * p.z);
  let h = sdf_warp(sdf_hit(bx(q, vec3f(0.7, 1.0, 0.7)), q), radians(120.0), length(p.xz), 1.0);
  return sdf_min(sdf_hit(p.y + 1.0, p), h);`;

/** params[0]: base color, roughness; params[1]: metallic, specular */
export const PARAM_SURFACE = "Surface(params[0].xyz, params[0].w, params[1].x, vec3f(0.0), params[1].y, si.N, 0.0, vec3f(0.2))";
export const matte = (c) => `Surface(vec3f(${c}), 1.0, 0.0, vec3f(0.0), 0.0, si.N, 0.0, vec3f(0.2))`;

const FLOOR = "si.P.y < -0.99";
const checker = (n) => `f32((i32(floor(si.P.x * ${n}.0)) + i32(floor(si.P.z * ${n}.0))) & 1)`;
const ballAndFloor = (ball, floor) => scene(FLOOR_AND_BALL, `surface_mix(${ball}, ${floor}, select(0.0, 1.0, ${FLOOR}))`);

const OPEN = scene(
  `var h = sdf_min(sdf_hit(p.y + 1.0, p), as_mat(length(p) - 1.0, 1u, p));
  h = sdf_min(h, as_mat(length(p - vec3f(2.2, 0.0, 0.0)) - 1.0, 2u, p));
  return sdf_min(h, as_mat(length(p - vec3f(-1.7, -0.5, 0.8)) - 0.5, 3u, p));`,
  `switch id {
    case 1u: { return Surface(vec3f(0.8, 0.1, 0.08), 0.4, 0.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2)); }
    case 2u: { return Surface(vec3f(1.0, 0.75, 0.3), 0.25, 1.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2)); }
    case 3u: { return Surface(vec3f(0.0), 0.5, 0.0, vec3f(6.0, 2.4, 0.6), 0.0, si.N, 0.0, vec3f(0.2)); }
    default: { return surface_default(si.N); }
  }`
);

const ROOM = scene(
  `var h = sdf_hit(min(bx(p - vec3f(0.0, -2.0, 0.0), vec3f(1.5, 0.05, 1.5) * 2.0), bx(p - vec3f(0.0, 2.0, 0.0), vec3f(3.0, 0.1, 3.0))), p);
  h = sdf_min(h, sdf_hit(bx(p - vec3f(0.0, 0.0, -2.0), vec3f(3.0, 3.0, 0.1)), p));
  h = sdf_min(h, as_mat(bx(p - vec3f(-2.0, 0.0, 0.0), vec3f(0.1, 3.0, 3.0)), 1u, p));
  h = sdf_min(h, as_mat(bx(p - vec3f(2.0, 0.0, 0.0), vec3f(0.1, 3.0, 3.0)), 2u, p));
  h = sdf_min(h, as_mat(bx(p - vec3f(0.0, 1.88, 0.0), vec3f(0.6, 0.05, 0.6)), 3u, p));
  h = sdf_min(h, sdf_hit(bx(p - vec3f(-0.7, -1.1, -0.6), vec3f(0.5, 0.9, 0.5)), p));
  return sdf_min(h, as_mat(length(p - vec3f(0.8, -1.3, 0.3)) - 0.6, 4u, p));`,
  `switch id {
    case 1u: { return Surface(vec3f(0.8, 0.1, 0.08), 0.9, 0.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2)); }
    case 2u: { return Surface(vec3f(0.1, 0.7, 0.1), 0.9, 0.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2)); }
    case 3u: { return Surface(vec3f(0.0), 0.5, 0.0, vec3f(12.0, 10.8, 8.4), 0.0, si.N, 0.0, vec3f(0.2)); }
    case 4u: { return Surface(vec3f(1.0, 0.8, 0.4), 0.15, 1.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2)); }
    default: { return surface_default(si.N); }
  }`
);

/** The pressure test's scenes for the denoiser, with their settings. */
export const DENOISE_SCENES = {
  mirror: {
    scene: ballAndFloor("Surface(vec3f(0.95), 0.03, 1.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2))", `Surface(vec3f(mix(0.05, 0.9, ${checker(2)})), 0.9, 0.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2))`),
  },
  glossfloor: {
    scene: ballAndFloor("Surface(vec3f(0.8, 0.2, 0.1), 0.6, 0.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2))", `Surface(vec3f(0.9), mix(0.05, 0.5, ${checker(2)}), 1.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2))`),
  },
  emitpat: {
    scene: ballAndFloor("Surface(vec3f(0.8), 0.6, 0.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2))", `Surface(vec3f(0.5), 0.9, 0.0, vec3f(1.0, 0.6, 0.2) * (1.0 + 2.0 * ${checker(2)}), 0.5, si.N, 0.0, vec3f(0.2))`),
    rs: { skyColor: [0.05, 0.05, 0.05], sunStrength: 0 },
  },
  finetex: {
    scene: ballAndFloor("Surface(vec3f(0.8), 0.6, 0.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2))", `Surface(vec3f(mix(0.02, 0.9, ${checker(12)})), 0.4, 0.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2))`),
  },
  open: { scene: OPEN },
  room: { scene: ROOM, rs: { maxBounces: 8 }, cam: { yaw: 0, pitch: 0, distance: 6.5 } },
  twist: { scene: scene(TWIST, "Surface(vec3f(0.7, 0.5, 0.3), 0.4, 0.0, vec3f(0.0), 0.5, si.N, 0.0, vec3f(0.2))"), cam: { distance: 8 } },
};

export { OPEN, ROOM };
