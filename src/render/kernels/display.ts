/*
 * The display pass: a fullscreen triangle that resolves the accumulation for the canvas.
 * A pixel uses the full-resolution average once it has a sample, otherwise a bilinear
 * read of the low-resolution region, otherwise the background. At half resolution (opts.y = 2)
 * the full region is itself read bilinearly, at half the canvas coordinates. Then exposure, the
 * tonemap and sRGB encoding (AgX's curve already outputs display values).
 */
export const DISPLAY_SHADER = `
struct Display {
  // x: first vec4f of the full region; y, z: its size; w: debug view (shown untonemapped)
  full: vec4u,
  // x: first vec4f of the low region; y, z: its size, 0 when unused; w: the scale
  low: vec4u,
  // x, y: tiles per row in the full and low regions; z: first low tile's epoch slot; w: seed
  tiles: vec4u,
  // x: exposure multiplier; y: canvas pixels per traced pixel (1 or 2)
  opts: vec4f,
  // x: tonemap (0 AgX, 1 ACES, 2 clamp); y: tile size; z: 1 to show the denoised image; w: the low region's tile size
  mode: vec4u,
  // rgb: background, already display-encoded
  bg: vec4f,
}

@group(0) @binding(0) var<uniform> disp: Display;
@group(0) @binding(1) var<storage, read> accum: array<vec4f>;
@group(0) @binding(2) var<storage, read> tile_epoch: array<u32>;
// per pixel of the full region: rgb as three halves
@group(0) @binding(3) var<storage, read> denoised: array<vec2u>;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

fn low_at(x: i32, y: i32) -> vec4f {
  let cx = u32(clamp(x, 0, i32(disp.low.y) - 1));
  let cy = u32(clamp(y, 0, i32(disp.low.z) - 1));
  if (tile_epoch[disp.tiles.z + (cy / disp.mode.w) * disp.tiles.y + cx / disp.mode.w] != disp.tiles.w) {
    return vec4f(0.0);
  }
  return accum[disp.low.x + cy * disp.low.y + cx];
}

// The full region's pixel, as its color and 1 in w, or 0 in w where it has no sample yet.
fn full_at(x: i32, y: i32) -> vec4f {
  let cx = u32(clamp(x, 0, i32(disp.full.y) - 1));
  let cy = u32(clamp(y, 0, i32(disp.full.z) - 1));
  if (tile_epoch[(cy / disp.mode.y) * disp.tiles.x + cx / disp.mode.y] != disp.tiles.w) {
    return vec4f(0.0);
  }
  let a = accum[disp.full.x + cy * disp.full.y + cx];
  if (a.w <= 0.0) {
    return vec4f(0.0);
  }
  if (disp.mode.z != 0u) {
    let d = denoised[cy * disp.full.y + cx];
    return vec4f(unpack2x16float(d.x), unpack2x16float(d.y).x, 1.0);
  }
  return vec4f(a.rgb / a.w, 1.0);
}

fn srgb(c: vec3f) -> vec3f {
  let x = clamp(c, vec3f(0.0), vec3f(1.0));
  return select(1.055 * pow(x, vec3f(1.0 / 2.4)) - 0.055, x * 12.92, x <= vec3f(0.0031308));
}

// Minimal AgX (Benjamin Wrensch's fit of Troy Sobotka's AgX base), display-encoded output.
fn agx_contrast(x: vec3f) -> vec3f {
  let x2 = x * x;
  let x4 = x2 * x2;
  return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}

fn agx(c: vec3f) -> vec3f {
  let m = mat3x3f(
    0.842479062253094, 0.0423282422610123, 0.0423756549057051,
    0.0784335999999992, 0.878468636469772, 0.0784336,
    0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  let m_inv = mat3x3f(
    1.19687900512017, -0.0528968517574562, -0.0529716355144438,
    -0.0980208811401368, 1.15190312990417, -0.0980434501171241,
    -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  let min_ev = -12.47393;
  let max_ev = 4.026069;
  var v = m * max(c, vec3f(1e-10));
  v = clamp(log2(v), vec3f(min_ev), vec3f(max_ev));
  v = (v - min_ev) / (max_ev - min_ev);
  return clamp(m_inv * agx_contrast(v), vec3f(0.0), vec3f(1.0));
}

// Narkowicz's fit of the ACES filmic curve.
fn aces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}

@fragment
fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let x = u32(pos.x);
  let y = u32(pos.y);
  var c = vec3f(0.0);
  var have = false;
  if (disp.opts.y > 1.0) {
    // taps without a sample are left out, and a pixel with none falls through to the low region
    let f = pos.xy / disp.opts.y - 0.5;
    let i0 = vec2i(floor(f));
    let fr = f - floor(f);
    var sum = vec3f(0.0);
    var wsum = 0.0;
    for (var k = 0; k < 4; k++) {
      let o = vec2i(k & 1, k >> 1u);
      let a = full_at(i0.x + o.x, i0.y + o.y);
      let wt = select(1.0 - fr.x, fr.x, o.x == 1) * select(1.0 - fr.y, fr.y, o.y == 1);
      if (a.w > 0.0) {
        sum += a.rgb * wt;
        wsum += wt;
      }
    }
    if (wsum > 1e-6) {
      c = sum / wsum;
      have = true;
    }
  } else if (x < disp.full.y && y < disp.full.z) {
    let a = full_at(i32(x), i32(y));
    if (a.w > 0.0) {
      c = a.rgb;
      have = true;
    }
  }
  if (!have && disp.low.y > 0u) {
    let f = pos.xy / (f32(disp.low.w) * disp.opts.y) - 0.5;
    let i0 = vec2i(floor(f));
    let fr = f - floor(f);
    var sum = vec3f(0.0);
    var wsum = 0.0;
    for (var k = 0; k < 4; k++) {
      let o = vec2i(k & 1, k >> 1u);
      let a = low_at(i0.x + o.x, i0.y + o.y);
      let wt = select(1.0 - fr.x, fr.x, o.x == 1) * select(1.0 - fr.y, fr.y, o.y == 1);
      if (a.w > 0.0) {
        sum += a.rgb / a.w * wt;
        wsum += wt;
      }
    }
    if (wsum > 1e-6) {
      c = sum / wsum;
      have = true;
    }
  }
  if (!have) {
    return vec4f(disp.bg.rgb, 1.0);
  }
  if (disp.full.w != 0u) {
    return vec4f(clamp(c, vec3f(0.0), vec3f(1.0)), 1.0);
  }
  c *= disp.opts.x;
  let tm = disp.mode.x;
  if (tm == 0u) {
    return vec4f(agx(c), 1.0);
  } else if (tm == 1u) {
    return vec4f(srgb(aces(c)), 1.0);
  }
  return vec4f(srgb(c), 1.0);
}
`;

/** Size of Display in bytes: six vec4s. */
export const DISPLAY_BYTES = 6 * 16;
