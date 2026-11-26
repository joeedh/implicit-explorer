import { describe, expect, it } from "vitest";
import { compileDocument, WAVELET_DECL } from "../src/graph/codegen/index.js";
import { ImpDisplace, ImpOutput, ImpPlane, NoiseKind, NoiseStyle, TexNoise } from "../src/graph/nodes/index.js";
import { latticeModule } from "../src/graph/nodes/noise/lattice.js";
import {
  generateWaveletTile,
  WAVELET_N,
  WAVELET_SCALE,
  waveletEval,
  waveletTile,
} from "../src/graph/nodes/noise/wavelet.js";
import {
  WAVELET_GRADIENT_BOUND,
  waveletDifferenceBound,
  waveletGradientBound,
  waveletSlopeBound,
} from "../src/graph/nodes/noise/wavelet_bound.js";
import { add, emptyDoc, errors, link } from "./helpers.js";

const STYLES = [NoiseStyle.FBM, NoiseStyle.RIDGED, NoiseStyle.TURBULENCE];

/** A small seeded generator for test points. */
function points(count: number, range: number): number[][] {
  let s = 99;
  const r = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 4294967296) * 2 * range - range;
  };
  return Array.from({ length: count }, () => [r(), r(), r()]);
}

describe("wavelet noise", () => {
  it("the tile is deterministic, depends on the seed, and is built once", () => {
    const a = generateWaveletTile();
    expect(a.length).toBe(WAVELET_N ** 3);
    expect(generateWaveletTile()).toEqual(a);
    expect(waveletTile()).toEqual(a);
    expect(waveletTile()).toBe(waveletTile());
    expect(generateWaveletTile(1)).not.toEqual(a);
    // the coarse half is gone, so the mean is about 0
    const mean = a.reduce((s, v) => s + v, 0) / a.length;
    expect(Math.abs(mean)).toBeLessThan(1e-3);
    expect(a.every(Number.isFinite)).toBe(true);
  });

  it("the B-spline of the tile is periodic and continuous across the tile's edge", () => {
    const t = waveletTile();
    for (const q of points(200, 40)) {
      const v = waveletEval(t, q);
      for (let axis = 0; axis < 3; axis++) {
        const shifted = [...q];
        shifted[axis] += WAVELET_N;
        expect(waveletEval(t, shifted)).toBeCloseTo(v, 9);
      }
    }
    for (const edge of [0, WAVELET_N]) {
      const below = waveletEval(t, [edge - 1e-7, 3.3, 7.1]);
      const above = waveletEval(t, [edge + 1e-7, 3.3, 7.1]);
      expect(Math.abs(above - below)).toBeLessThan(1e-5);
    }
  });

  it("the coarse bound is the norm of the largest neighbour differences, wrap included", () => {
    // one coefficient of 1 in a tile of 4: its differences reach 1 along each axis
    const one = new Float32Array(64);
    one[0] = 1;
    expect(waveletDifferenceBound(one, 4)).toBeCloseTo(Math.sqrt(3), 12);
    // a ramp along x only jumps where it wraps
    const ramp = new Float32Array(64).map((_, i) => i % 4);
    expect(waveletDifferenceBound(ramp, 4)).toBeCloseTo(3, 12);
    expect(waveletDifferenceBound()).toBeCloseTo(13.73, 2);
  });

  it("the gradient search finds a known maximum, and doesn't go under it", () => {
    // f = a(x) + b(y) with a = [0, 1, 0, -1] and b = 2a: the slopes peak together, at √5
    const wave = [0, 1, 0, -1];
    const t = new Float32Array(64).map((_, i) => wave[i % 4] + 2 * wave[(i >> 2) % 4]);
    const r = waveletGradientBound(t, 1e-3, 4);
    expect(r.bound).toBeGreaterThanOrEqual(Math.sqrt(5));
    expect(r.bound).toBeLessThan(Math.sqrt(5) * 1.001);
    expect(r.sampled).toBeLessThanOrEqual(r.bound);
  });

  it("the slope bound holds the default tile's steepest slope, and is close to it", () => {
    const r = waveletGradientBound(waveletTile(), 1e-4);
    // the constant is the search's bound, rounded up
    expect(WAVELET_GRADIENT_BOUND).toBeGreaterThanOrEqual(r.bound);
    expect(WAVELET_GRADIENT_BOUND - r.bound).toBeLessThan(2e-3);
    expect(r.bound).toBeLessThan(r.sampled * 1.001);
    expect(r.bound).toBeLessThan(waveletDifferenceBound() / 2);
    expect(waveletSlopeBound()).toBeCloseTo(WAVELET_SCALE * WAVELET_GRADIENT_BOUND, 12);

    // central differences of the scaled basis stay under it, and come within 2/3 of it
    const t = waveletTile();
    const h = 1e-4;
    let steepest = 0;
    for (const q of points(4000, 40)) {
      let g2 = 0;
      for (let axis = 0; axis < 3; axis++) {
        const a = [...q];
        const b = [...q];
        a[axis] += h;
        b[axis] -= h;
        g2 += ((WAVELET_SCALE * (waveletEval(t, a) - waveletEval(t, b))) / (2 * h)) ** 2;
      }
      steepest = Math.max(steepest, Math.sqrt(g2));
    }
    expect(steepest).toBeLessThan(waveletSlopeBound());
    expect(steepest).toBeGreaterThan(waveletSlopeBound() / 1.5);
  });


  it("compiles in every style in a material, reading the tile the renderer declares", () => {
    for (const style of STYLES) {
      const doc = emptyDoc();
      const g = doc.materials[0].graph;
      const n = add(g, new TexNoise());
      n.props.kind.setValue(NoiseKind.WAVELET);
      n.props.style.setValue(style);
      const surf = g.nodes.find((x) => x.def.typeName === "ShdPrincipled")!;
      link(g, n, "value", surf, "roughness");
      const scene = compileDocument(doc);
      expect(errors(scene), `style ${style}`).toEqual([]);
      expect(scene.wgsl).toContain("nb_wavelet(");
      expect(scene.wgsl).toContain("wavelet_tile[");
      expect(scene.wgsl).toContain(`${WAVELET_SCALE} * s`);
      // the module doesn't declare its bindings
      expect(scene.wgsl).not.toContain(WAVELET_DECL);
    }
  });

  it("compiles in every style in the shape graph", () => {
    for (const style of STYLES) {
      const doc = emptyDoc();
      const g = doc.implicitGraph;
      for (const n of [...g.nodes]) {
        g.remove(n);
      }
      const noise = add(g, new TexNoise());
      noise.props.kind.setValue(NoiseKind.WAVELET);
      noise.props.style.setValue(style);
      const disp = add(g, new ImpDisplace());
      link(g, add(g, new ImpPlane()), "shape", disp, "shape");
      link(g, noise, "value", disp, "amount");
      link(g, disp, "shape", add(g, new ImpOutput()), "shape");
      const scene = compileDocument(doc);
      expect(errors(scene), `style ${style}`).toEqual([]);
      expect(scene.wgsl).toMatch(/fn (sdf_root|s_\d+)\(p: vec3f\)[^]*noise_wavelet_/);
    }
  });

  it("the lattice module for noise_check has the wavelet value and gradient", () => {
    const wgsl = latticeModule();
    expect(wgsl).toContain("fn nb_wavelet(");
    expect(wgsl).toContain("fn nb_wavelet_g(");
    expect(wgsl).toContain("fn noise_wavelet_ridged_grad(");
  });
});
