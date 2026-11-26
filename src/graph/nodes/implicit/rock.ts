import { FloatProperty, nodegraph } from "../../../pathux_core.js";
import type { EmitContext, EmitOutputs } from "../../codegen/context.js";
import { SdfSocket } from "../../sockets.js";
import { hashHelper } from "../noise/common.js";
import { ImplicitNode, SHAPE_OUT } from "./base.js";

/*
 * SDF fBm (Quilez, "fBm detail in SDFs"). Each octave puts a sphere of random radius on every
 * vertex of a grid, at most half a cell, which keeps the eight-corner search exact. The spheres
 * are clipped to a band around the shape and smoothly unioned with it. The next octave's grid
 * is the point mapped by twice a rotation, with distances halved. Only distance operations are
 * used, so the result stays 1-Lipschitz (plan 0009).
 */
const ROCK = `
fn rock_smin(a: f32, b: f32, k: f32) -> f32 {
  let kk = max(k, 1e-6);
  let h = clamp(0.5 + 0.5 * (b - a) / kk, 0.0, 1.0);
  return mix(b, a, h) - kk * h * (1.0 - h);
}

fn rock_base(p: vec3f, size: f32) -> f32 {
  let i = floor(p);
  let f = p - i;
  var d = 1e10;
  for (var k = 0u; k < 8u; k++) {
    let o = vec3f(vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u));
    let h = noise_hash(vec3i(i + o));
    let r = size * 0.5 * f32(h.x >> 8u) / 16777216.0;
    d = min(d, length(f - o) - r);
  }
  return d;
}

// 2 times a rotation, exactly: its rows are orthogonal and of length 2.
const ROCK_M = mat3x3f(0.0, 1.6, 1.2, -1.6, 0.72, -0.96, -1.2, -0.96, 1.28);

fn sdf_rock(d0: f32, p: vec3f, scale: f32, octaves: f32, size: f32, band: f32, smoothness: f32) -> f32 {
  let n_oct = u32(clamp(octaves, 1.0, 8.0));
  let sc = clamp(scale, 1e-3, 1e4);
  let sz = clamp(size, 0.0, 1.0);
  let bw = max(band, 0.0);
  let sm = max(smoothness, 1e-3);
  var d = d0;
  var s = 1.0 / sc;
  var q = clamp(p * sc, vec3f(-1e9), vec3f(1e9));
  for (var i = 0u; i < n_oct; i++) {
    let e = d - bw * s;
    // rock_base is at most √3/2, the farthest a point is from a grid vertex. When e clears it by
    // the blend width, the clip gives e exactly, so far from the shape the lumps are skipped.
    var clipped = e;
    if (e - 0.8661 * s < max(sm * s, 1e-6)) {
      let n = s * rock_base(q, sz);
      clipped = -rock_smin(-n, -e, sm * s);
    }
    d = rock_smin(clipped, d, sm * s);
    q = ROCK_M * q;
    s *= 0.5;
  }
  return d;
}`;

export class ImpRockDetail extends ImplicitNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpRockDetail",
      uiName: "Rock Detail",
      description:
        "Adds rocky lumps to a shape's surface, finer with each layer. Unlike Displace with a noise, the result stays a true " +
        "distance, so it renders as fast as the shape itself",
      inputs: {
        shape: new SdfSocket("in", { uiName: "Shape", description: "The shape to add detail to" }),
      },
      outputs: { shape: new SdfSocket("out", SHAPE_OUT) },
      props: {
        scale: new FloatProperty(4)
          .setUIName("Scale")
          .setDescription("How many lumps of the first layer fit in one unit of distance")
          .setRange(0.001, 10000)
          .noUnits(),
        octaves: new FloatProperty(4)
          .setUIName("Layers")
          .setDescription("How many layers of finer lumps to add, from 1 to 8. Each one halves the size")
          .setRange(1, 8)
          .noUnits(),
        size: new FloatProperty(0.8)
          .setUIName("Lump size")
          .setDescription("How large the lumps are, from 0 to 1, as a share of the largest size that keeps them separate")
          .setRange(0, 1)
          .noUnits(),
        band: new FloatProperty(0.1)
          .setUIName("Band")
          .setDescription("How far from the surface lumps reach, in units of the layer's cell size")
          .setRange(0, 10)
          .noUnits(),
        smoothness: new FloatProperty(0.3)
          .setUIName("Smoothness")
          .setDescription("How softly the lumps blend into the surface, in units of the layer's cell size")
          .setRange(0.001, 10)
          .noUnits(),
      },
    };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    hashHelper(ctx);
    ctx.helper("sdf_rock", ROCK);
    ctx.cost(2 * 15);
    const h = ctx.input("shape");
    const args = ["scale", "octaves", "size", "band", "smoothness"].map((k) => ctx.param(k)).join(", ");
    const d = ctx.temp(`sdf_rock(${h}.d, ${ctx.p}, ${args})`);
    // the input's own allowance for being scaled down, carried over
    return { shape: ctx.temp(`SdfHit(${d}, ${d} + (${h}.near - ${h}.d), ${h}.mat, ${h}.plocal)`) };
  }
}
nodegraph.registerNodeType(ImpRockDetail);

/** The WGSL, for tools/noise_bounds.mjs. */
export const ROCK_WGSL = ROCK;
