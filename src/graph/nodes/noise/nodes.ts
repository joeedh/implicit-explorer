import { EnumProperty, nodegraph } from "../../../pathux_core.js";
import { GraphFamily } from "../../../core/document/families.js";
import { AppNode, type NodeFamily } from "../../base.js";
import type { Bound, BoundContext } from "../../codegen/bounds.js";
import type { DualContext, EmitContext, EmitOutputs } from "../../codegen/context.js";
import { ScalarSocket, VectorSocket } from "../../sockets.js";
import { NOISE_COST, NoiseStyle } from "./common.js";

export { NoiseStyle };
import { latticeNoise, latticeNoiseGrad, type LatticeKind } from "./lattice.js";
import { cellsHelper } from "./cells.js";
import { MAX_IMPULSES, sparseGradHelper, sparseHelper } from "./sparse.js";
import { erodedGradHelper, erodedHelper, WARP_CHANNELS, warpExpr } from "./warp.js";
import { basisSlope, noiseBound, octaveGain } from "./bounds.js";
import { chain, dualPoint, dualSample, mapped, warnConstant } from "./dual.js";
import "./wavelet.js";

/** Noise nodes that both graphs use. */
class NoiseNode extends AppNode {
  static override nodeFamily(): NodeFamily {
    return "both";
  }
  /** An unlinked vector reads the point (samplePoint). */
  override readsPoint(ctx: EmitContext): boolean {
    return !ctx.linked("vector");
  }
}

/** Noise nodes whose slope can't be usefully bounded, so the shape graph doesn't list them. */
class ShadingNoiseNode extends AppNode {
  static override nodeFamily(): NodeFamily {
    return GraphFamily.SHADER;
  }
  override readsPoint(ctx: EmitContext): boolean {
    return !ctx.linked("vector");
  }
}

/** The dual of a noise whose gradient twin takes (q, ...args) and returns a NoiseSample. */
function sampledDual(ctx: DualContext, fn: string, args: readonly string[], half: boolean): string | undefined {
  const p = dualPoint(ctx);
  if (p === undefined) {
    return undefined;
  }
  const q = dualSample(ctx, p);
  const s = ctx.temp(`${fn}(${[`${q}.v`, ...args].join(", ")})`);
  return mapped(ctx, ctx.temp(chain(ctx, `${s}.v`, `${s}.g`, q)), half);
}

/** The point a noise samples: its vector input, or the local point of the graph it's in. */
function samplePoint(ctx: EmitContext): string {
  if (ctx.linked("vector")) {
    return ctx.input("vector");
  }
  return ctx.family === GraphFamily.IMPLICIT ? ctx.p : `${ctx.si}.Plocal`;
}

const VECTOR_TIP =
  "Where to sample the noise. Unlinked, it's the local position: in a material, the space of the Set Material node, so " +
  "the texture moves with a shape whose Set Material comes before its Transform; in the shape graph, the point being evaluated";

const vectorIn = () => new VectorSocket("in", { uiName: "Vector", description: VECTOR_TIP, noDefault: true });
const scaleIn = (value: number) =>
  new ScalarSocket("in", { uiName: "Scale", description: "How many features fit in one unit of distance" }, value);
const octaveInputs = () => ({
  detail: new ScalarSocket("in", { uiName: "Detail", description: "How many layers of finer noise to add, from 1 to 8" }, 2),
  roughness: new ScalarSocket(
    "in",
    { uiName: "Roughness", description: "How strong each finer layer is next to the one before, from 0 to 1" },
    0.5
  ),
  lacunarity: new ScalarSocket(
    "in",
    { uiName: "Lacunarity", description: "How much finer each layer is than the one before, from 1 to 8" },
    2
  ),
});

export enum NoiseKind {
  GRADIENT,
  VALUE,
  SIMPLEX,
  WAVELET,
}

const KIND_NAME: Record<NoiseKind, LatticeKind> = {
  [NoiseKind.GRADIENT]: "gradient",
  [NoiseKind.VALUE]: "value",
  [NoiseKind.SIMPLEX]: "simplex",
  [NoiseKind.WAVELET]: "wavelet",
};

export class TexNoise extends NoiseNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "TexNoise",
      uiName: "Noise",
      description: "A random pattern that varies smoothly in space, from 0 to 1",
      inputs: { vector: vectorIn(), scale: scaleIn(5), ...octaveInputs() },
      outputs: { value: new ScalarSocket("out", { uiName: "Value", description: "The noise, from 0 to 1" }) },
      props: {
        kind: new EnumProperty(NoiseKind.GRADIENT, {
          Gradient: NoiseKind.GRADIENT,
          Value: NoiseKind.VALUE,
          Simplex: NoiseKind.SIMPLEX,
          Wavelet: NoiseKind.WAVELET,
        })
          .setUIName("Kind")
          .setDescription(
            "Gradient noise looks natural. Value noise is blockier, with stronger contrast. Simplex is like Gradient, " +
              "faster, with fewer straight lines. Wavelet keeps each layer to one size of feature, so fine layers don't blur"
          ),
        style: new EnumProperty(NoiseStyle.FBM, {
          Smooth: NoiseStyle.FBM,
          Ridged: NoiseStyle.RIDGED,
          Turbulence: NoiseStyle.TURBULENCE,
        })
          .setUIName("Style")
          .setDescription(
            "How the layers add up. Smooth sums them. Ridged makes sharp crests where the noise crosses its middle, as in " +
              "mountain ranges. Turbulence makes sharp creases there instead, as in billowing smoke"
          ),
      },
    };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    const kind = KIND_NAME[ctx.constant("kind") as NoiseKind] ?? "gradient";
    const style = (ctx.constant("style") as NoiseStyle | undefined) ?? NoiseStyle.FBM;
    let noise: ReturnType<typeof latticeNoise>;
    try {
      noise = latticeNoise(ctx, kind, style);
    } catch {
      ctx.error(`The ${kind} noise isn't available in this version`);
      return { value: "0.5" };
    }
    ctx.cost(NOISE_COST);
    const args = ["detail", "roughness", "lacunarity"].map((k) => ctx.input(k)).join(", ");
    const raw = `${noise.fn}(${samplePoint(ctx)} * ${ctx.input("scale")}, ${args})`;
    const mapped = noise.mapped || style !== NoiseStyle.FBM ? raw : `(0.5 + 0.5 * ${raw})`;
    return { value: ctx.temp(`clamp(${mapped}, 0.0, 1.0)`) };
  }

  /** Through the twin of every kind and style; the legacy fBm's twin is the generic loop's. */
  override emitDual(ctx: DualContext): EmitOutputs | undefined {
    const kind = KIND_NAME[ctx.constant("kind") as NoiseKind] ?? "gradient";
    const style = (ctx.constant("style") as NoiseStyle | undefined) ?? NoiseStyle.FBM;
    let fn: string;
    try {
      fn = latticeNoiseGrad(ctx, kind, style);
    } catch {
      ctx.error(`The ${kind} noise isn't available in this version`);
      return { value: ctx.lift("0.5", "float") };
    }
    ctx.cost(NOISE_COST);
    warnConstant(ctx, this, ["roughness", "lacunarity"]);
    const value = sampledDual(ctx, fn, ["detail", "roughness", "lacunarity"].map((k) => ctx.value(k)), style === NoiseStyle.FBM);
    return value === undefined ? undefined : { value };
  }

  /** k · |Scale| · L₀ · Σaᵢfᵢ/A, with k = 0.5 for Smooth, whose output is 0.5 + 0.5 · raw. */
  override bounds(ctx: BoundContext): Record<string, Bound> {
    const kind = KIND_NAME[ctx.read("kind") as NoiseKind] ?? "gradient";
    const k = ctx.read("style") === NoiseStyle.FBM ? 0.5 : 1;
    const l0 = basisSlope(kind);
    const value = noiseBound(ctx, ["scale", "detail", "roughness", "lacunarity"], ([s, d, r, l]) => k * l0 * s * octaveGain(d, r, l), ONE);
    return { value };
  }
}
nodegraph.registerNodeType(TexNoise);

const ONE = () => 1;

export enum CellsKind {
  F1,
  F2,
  F2_MINUS_F1,
}

export class TexCells extends NoiseNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "TexCells",
      uiName: "Cells",
      description: "Distances to random points scattered in space, which form cells like stones, scales or foam",
      inputs: {
        vector: vectorIn(),
        scale: scaleIn(5),
        randomness: new ScalarSocket(
          "in",
          { uiName: "Randomness", description: "How far the points stray from a regular grid, from 0 to 1" },
          1
        ),
      },
      outputs: {
        distance: new ScalarSocket("out", {
          uiName: "Distance",
          description: "The distance the Kind picks, in cells, from 0 to 1",
        }),
        cell: new ScalarSocket("out", {
          uiName: "Cell value",
          description: "A random number from 0 to 1 for the nearest point's cell. It jumps at cell borders",
        }),
      },
      props: {
        kind: new EnumProperty(CellsKind.F1, {
          Nearest: CellsKind.F1,
          "Second nearest": CellsKind.F2,
          Edges: CellsKind.F2_MINUS_F1,
        })
          .setUIName("Kind")
          .setDescription(
            "Nearest is the distance to the nearest point, round bumps. Second nearest is to the next one, which looks " +
              "like cracked mud. Edges is their difference, 0 on the borders between cells"
          ),
      },
    };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    const fn = cellsHelper(ctx);
    ctx.cost(2 * NOISE_COST);
    const c = ctx.temp(`${fn}(${samplePoint(ctx)} * ${ctx.input("scale")}, ${ctx.input("randomness")})`);
    const kind = ctx.constant("kind") as CellsKind;
    const d = kind === CellsKind.F2 ? `${c}.f2` : kind === CellsKind.F2_MINUS_F1 ? `(${c}.f2 - ${c}.f1)` : `${c}.f1`;
    return { distance: ctx.temp(`clamp(${d}, 0.0, 1.0)`), cell: `${c}.id` };
  }

  /** g1 and g2 are F1's and F2's gradients in q. The cell value jumps, so its derivative is 0. */
  override emitDual(ctx: DualContext): EmitOutputs | undefined {
    const p = dualPoint(ctx);
    if (p === undefined) {
      return undefined;
    }
    const fn = cellsHelper(ctx);
    ctx.cost(2 * NOISE_COST);
    warnConstant(ctx, this, ["randomness"]);
    const q = dualSample(ctx, p);
    const c = ctx.temp(`${fn}(${q}.v, ${ctx.value("randomness")})`);
    const kind = ctx.constant("kind") as CellsKind;
    const [v, g] =
      kind === CellsKind.F2 ? [`${c}.f2`, `${c}.g2`] : kind === CellsKind.F2_MINUS_F1 ? [`(${c}.f2 - ${c}.f1)`, `(${c}.g2 - ${c}.g1)`] : [`${c}.f1`, `${c}.g1`];
    return { distance: mapped(ctx, ctx.temp(chain(ctx, v, g, q)), false), cell: ctx.lift(`${c}.id`, "float") };
  }

  /** F1 and F2 are distances, slope 1 in cell space; F2 − F1 is 2. Cell jumps at the edges. */
  override bounds(ctx: BoundContext): Record<string, Bound> {
    const k = ctx.read("kind") === CellsKind.F2_MINUS_F1 ? 2 : 1;
    const distance = noiseBound(ctx, ["scale", "randomness"], ([s]) => k * s, ONE);
    const cell = distance.varies ? { varies: true, M: ONE } : distance;
    return { distance, cell };
  }
}
nodegraph.registerNodeType(TexCells);

export class TexWarp extends NoiseNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "TexWarp",
      uiName: "Warp",
      description:
        "Moves a point by a smooth random amount. Feed the result to another noise's Vector to make swirls and folds",
      inputs: {
        vector: vectorIn(),
        strength: new ScalarSocket("in", { uiName: "Strength", description: "How far the point moves at most" }, 0.25),
        scale: scaleIn(2),
        detail: new ScalarSocket("in", { uiName: "Detail", description: "How many layers of finer movement, from 1 to 8" }, 2),
      },
      outputs: { vector: new VectorSocket("out", { uiName: "Vector", description: "The moved point" }) },
    };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    ctx.cost(3 * NOISE_COST);
    const v = ctx.temp(samplePoint(ctx));
    return { vector: ctx.temp(warpExpr(ctx, v, ctx.input("strength"), ctx.input("scale"), ctx.input("detail"))) };
  }

  /** v + Strength · w, each of w's channels through the gradient fBm's twin. */
  override emitDual(ctx: DualContext): EmitOutputs | undefined {
    const v = dualPoint(ctx);
    if (v === undefined) {
      return undefined;
    }
    ctx.cost(3 * NOISE_COST);
    const fn = latticeNoiseGrad(ctx, "gradient", NoiseStyle.FBM);
    const q = dualSample(ctx, v);
    const detail = ctx.value("detail");
    // the plain warp recentres the legacy fBm, which gives the twin's raw value
    const channels = WARP_CHANNELS.map((off) => {
      const s = ctx.temp(`${fn}(${q}.v + ${off}, ${detail}, 0.5, 2.0)`);
      return ctx.temp(chain(ctx, `${s}.v`, `${s}.g`, q));
    });
    const w = ctx.temp(ctx.dual.construct(3, channels));
    const moved = ctx.dual.call("mul", 3, ctx.dual.call("splat", 3, ctx.input("strength")), w);
    return { vector: ctx.temp(ctx.dual.call("add", 3, v, moved)) };
  }

  /**
   * V + Strength · N(V · Scale), where each of N's three channels is a gradient fBm recentred
   * to slope |Scale| · L₀ · gain: so L_V · (1 + |Strength| · √3 · that).
   */
  override bounds(ctx: BoundContext): Record<string, Bound> {
    const l0 = basisSlope("gradient");
    return { vector: noiseBound(ctx, ["strength", "scale", "detail"], ([a, s, d]) => 1 + a * Math.sqrt(3) * s * l0 * octaveGain(d, 0.5, 2)) };
  }
}
nodegraph.registerNodeType(TexWarp);

const impulsesIn = () =>
  new ScalarSocket(
    "in",
    { uiName: "Impulses", description: `How many random spots each cell holds, from 1 to ${MAX_IMPULSES}. More is smoother and slower` },
    4
  );

export class TexGabor extends ShadingNoiseNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "TexGabor",
      uiName: "Gabor Noise",
      description: "Noise made of short wave trains, for stripes, grain and brushed patterns. Materials only",
      inputs: {
        vector: vectorIn(),
        scale: scaleIn(4),
        frequency: new ScalarSocket("in", { uiName: "Frequency", description: "How many waves fit in one cell, from 0 to 16" }, 2),
        direction: new VectorSocket(
          "in",
          { uiName: "Direction", description: "Which way the waves run. Zero makes each spot pick its own direction" },
          [0, 0, 0]
        ),
        bandwidth: new ScalarSocket(
          "in",
          { uiName: "Bandwidth", description: "How quickly each wave train fades, from 0.05 to 4. Higher is shorter" },
          1
        ),
        impulses: impulsesIn(),
      },
      outputs: { value: new ScalarSocket("out", { uiName: "Value", description: "The noise, from 0 to 1" }) },
    };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    const fn = sparseHelper(ctx, true);
    ctx.cost(4 * NOISE_COST);
    const args = [ctx.input("impulses"), ctx.input("frequency"), ctx.input("direction"), ctx.input("bandwidth")].join(", ");
    return { value: ctx.temp(`clamp(0.5 + 0.5 * ${fn}(${samplePoint(ctx)} * ${ctx.input("scale")}, ${args}), 0.0, 1.0)`) };
  }

  override emitDual(ctx: DualContext): EmitOutputs | undefined {
    const fn = sparseGradHelper(ctx, true);
    ctx.cost(4 * NOISE_COST);
    warnConstant(ctx, this, ["frequency", "direction", "bandwidth"]);
    const value = sampledDual(ctx, fn, ["impulses", "frequency", "direction", "bandwidth"].map((k) => ctx.value(k)), true);
    return value === undefined ? undefined : { value };
  }
}
nodegraph.registerNodeType(TexGabor);

export class TexSparse extends ShadingNoiseNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "TexSparse",
      uiName: "Spot Noise",
      description: "Noise made of soft round spots of random strength, scattered in space. Materials only",
      inputs: { vector: vectorIn(), scale: scaleIn(4), impulses: impulsesIn() },
      outputs: { value: new ScalarSocket("out", { uiName: "Value", description: "The noise, from 0 to 1" }) },
    };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    const fn = sparseHelper(ctx, false);
    ctx.cost(3 * NOISE_COST);
    return {
      value: ctx.temp(`clamp(0.5 + 0.5 * ${fn}(${samplePoint(ctx)} * ${ctx.input("scale")}, ${ctx.input("impulses")}), 0.0, 1.0)`),
    };
  }

  override emitDual(ctx: DualContext): EmitOutputs | undefined {
    const fn = sparseGradHelper(ctx, false);
    ctx.cost(3 * NOISE_COST);
    const value = sampledDual(ctx, fn, [ctx.value("impulses")], true);
    return value === undefined ? undefined : { value };
  }
}
nodegraph.registerNodeType(TexSparse);

export class TexEroded extends ShadingNoiseNode {
  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "TexEroded",
      uiName: "Eroded Noise",
      description: "Layered noise whose finer layers fade on steep slopes, like weathered terrain. Materials only",
      inputs: {
        vector: vectorIn(),
        scale: scaleIn(3),
        ...octaveInputs(),
        erosion: new ScalarSocket(
          "in",
          { uiName: "Erosion", description: "How strongly slopes smooth out the finer layers, from 0 to 16" },
          1
        ),
      },
      outputs: { value: new ScalarSocket("out", { uiName: "Value", description: "The noise, from 0 to 1" }) },
    };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    const fn = erodedHelper(ctx, "gradient");
    ctx.cost(2 * NOISE_COST);
    const args = ["detail", "roughness", "lacunarity", "erosion"].map((k) => ctx.input(k)).join(", ");
    return { value: ctx.temp(`clamp(0.5 + 0.5 * ${fn}(${samplePoint(ctx)} * ${ctx.input("scale")}, ${args}), 0.0, 1.0)`) };
  }

  /** Exact, through the gradient noise's Hessian (warp.ts). */
  override emitDual(ctx: DualContext): EmitOutputs | undefined {
    const fn = erodedGradHelper(ctx);
    ctx.cost(2 * NOISE_COST);
    warnConstant(ctx, this, ["roughness", "lacunarity", "erosion"]);
    const value = sampledDual(ctx, fn, ["detail", "roughness", "lacunarity", "erosion"].map((k) => ctx.value(k)), true);
    return value === undefined ? undefined : { value };
  }
}
nodegraph.registerNodeType(TexEroded);
