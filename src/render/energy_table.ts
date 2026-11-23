/** Entries along each axis. The columns are cos^(1/3), the rows roughness from MIN_ROUGHNESS to 1. */
export const ENERGY_SIZE = 32;
export const MIN_ROUGHNESS = 0.03;
/** The WGSL side is an array of vec4f with two entries in each. */
export const ENERGY_BYTES = ENERGY_SIZE * ENERGY_SIZE * 8;

/**
 * The share of light GGX reflects in one scattering at a view angle, when F = 1 (first) and
 * when F = (1 - h.v)^5 (second): the two terms of its total reflection under Schlick's F.
 * Integrated over visible normals with n points of the R2 sequence.
 */
export function ggxEnergy(nv: number, alpha: number, n: number): [number, number] {
  const sv = Math.sqrt(1 - nv * nv);
  const lambda = (c: number) => 0.5 * (Math.sqrt(1 + (alpha * alpha * (1 - c * c)) / (c * c)) - 1);
  const lv = lambda(nv);
  const wl = Math.hypot(alpha * sv, nv);
  const wx = (alpha * sv) / wl;
  const wz = nv / wl;
  const g = 1.324717957244746;
  let e = 0;
  let b = 0;
  for (let i = 0; i < n; i++) {
    const u1 = (0.5 + i / g) % 1;
    const u2 = (0.5 + i / (g * g)) % 1;
    const z = (1 - u2) * (1 + wz) - wz;
    const s = Math.sqrt(Math.max(0, 1 - z * z));
    const hx = (s * Math.cos(2 * Math.PI * u1) + wx) * alpha;
    const hy = s * Math.sin(2 * Math.PI * u1) * alpha;
    const hz = Math.max(z + wz, 0);
    const hl = Math.hypot(hx, hy, hz);
    const hv = (hx * sv + hz * nv) / hl;
    const lz = (2 * hv * hz) / hl - nv;
    if (lz > 0 && hv > 0) {
      const weight = (1 + lv) / (1 + lv + lambda(lz));
      e += weight;
      b += weight * (1 - hv) ** 5;
    }
  }
  return [e / n, b / n];
}

/** Fills the table the kernels look reflected energy up in (kernels/bsdf.ts). */
export function buildEnergyTable(samples = 512): Float32Array<ArrayBuffer> {
  const n = ENERGY_SIZE;
  const out = new Float32Array(n * n * 2);
  for (let j = 0; j < n; j++) {
    const rough = MIN_ROUGHNESS + ((1 - MIN_ROUGHNESS) * j) / (n - 1);
    for (let i = 0; i < n; i++) {
      const nv = Math.max(1e-4, (i / (n - 1)) ** 3);
      out.set(ggxEnergy(nv, rough * rough, samples), (j * n + i) * 2);
    }
  }
  return out;
}

/** The kernel's bilinear lookup, for tests. */
export function lookupEnergy(table: Float32Array, nv: number, rough: number): [number, number] {
  const n = ENERGY_SIZE;
  const x = Math.cbrt(Math.max(nv, 0)) * (n - 1);
  const y = ((rough - MIN_ROUGHNESS) / (1 - MIN_ROUGHNESS)) * (n - 1);
  const i = Math.max(0, Math.min(n - 2, Math.floor(x)));
  const j = Math.max(0, Math.min(n - 2, Math.floor(y)));
  const u = x - i;
  const v = y - j;
  const at = (a: number, b: number, c: number) => table[(b * n + a) * 2 + c];
  const mix = (c: number) =>
    (at(i, j, c) * (1 - u) + at(i + 1, j, c) * u) * (1 - v) + (at(i, j + 1, c) * (1 - u) + at(i + 1, j + 1, c) * u) * v;
  return [mix(0), mix(1)];
}
