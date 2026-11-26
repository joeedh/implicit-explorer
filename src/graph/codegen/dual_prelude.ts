/*
 * WGSL for dual numbers (plan 0008). A Dn holds a value v (f32 or vecNf) and its derivative
 * with respect to world position P: d[k] = ∂v/∂P_k, so d is a vec3f for D1 and a mat3xNf for
 * the vectors. Either way d[k] has v's type, so one template covers every size.
 *
 * Each helper differentiates exactly the WGSL the value mode emits for the same operation,
 * guards included, and none of them gives NaN for a finite input. Helpers reach the module
 * through EmitContext.helper, only when something calls them.
 */

export type Size = 1 | 2 | 3 | 4;
export type HelperSink = (name: string, wgsl: string) => void;

/** f32 or vecNf. */
export function valueType(n: number): string {
  return n === 1 ? "f32" : `vec${n}f`;
}

/** The type of a Dn's d field. */
export function derivType(n: number): string {
  return n === 1 ? "vec3f" : `mat3x${n}f`;
}

/** The f32 constant c at size n. */
function c(value: string, n: number): string {
  return n === 1 ? value : `vec${n}f(${value})`;
}

/** WGSL of a derivative whose column k is col(k). */
export function columns(n: number, col: (k: number) => string): string {
  return `${derivType(n)}(${[0, 1, 2].map(col).join(", ")})`;
}

const STRUCTS = (n: number) => `struct D${n} {\n  v: ${valueType(n)},\n  d: ${derivType(n)},\n}`;

/** Elementwise rules: the value, and the partial derivative for each argument, as WGSL in x, y, z and v. */
interface Rule {
  args: 1 | 2 | 3;
  /** Lets computed before the value; they may use x, y and z. */
  pre?: (n: number) => string[];
  value: (n: number) => string;
  partials: (n: number) => string[];
}

const zero = (n: number) => c("0.0", n);
const one = (n: number) => c("1.0", n);
const pick = (cond: string, n: number) => `select(${zero(n)}, ${one(n)}, ${cond})`;

const RULES: Record<string, Rule> = {
  neg: { args: 1, value: () => "-x", partials: (n) => [c("-1.0", n)] },
  sin: { args: 1, value: () => "sin(x)", partials: () => ["cos(x)"] },
  cos: { args: 1, value: () => "cos(x)", partials: () => ["-sin(x)"] },
  tan: { args: 1, value: () => "tan(x)", partials: (n) => [`${one(n)} + v * v`] },
  atan: { args: 1, value: () => "atan(x)", partials: (n) => [`${one(n)} / (${one(n)} + x * x)`] },
  abs: { args: 1, value: () => "abs(x)", partials: () => ["sign(x)"] },
  sign: { args: 1, value: () => "sign(x)", partials: (n) => [zero(n)] },
  floor: { args: 1, value: () => "floor(x)", partials: (n) => [zero(n)] },
  ceil: { args: 1, value: () => "ceil(x)", partials: (n) => [zero(n)] },
  fract: { args: 1, value: () => "fract(x)", partials: (n) => [one(n)] },
  exp: { args: 1, value: () => "exp(x)", partials: () => ["v"] },
  radians: { args: 1, value: () => "radians(x)", partials: (n) => [c(String(Math.PI / 180), n)] },
  degrees: { args: 1, value: () => "degrees(x)", partials: (n) => [c(String(180 / Math.PI), n)] },
  // the value clamps, so the derivative is 0 outside -1..1 and capped at the ends
  asin: {
    args: 1,
    value: (n) => `asin(clamp(x, ${c("-1.0", n)}, ${one(n)}))`,
    partials: (n) => [`select(${zero(n)}, inverseSqrt(max(${one(n)} - x * x, ${c("1e-12", n)})), abs(x) < ${one(n)})`],
  },
  acos: {
    args: 1,
    value: (n) => `acos(clamp(x, ${c("-1.0", n)}, ${one(n)}))`,
    partials: (n) => [`select(${zero(n)}, -inverseSqrt(max(${one(n)} - x * x, ${c("1e-12", n)})), abs(x) < ${one(n)})`],
  },
  sqrt: {
    args: 1,
    value: (n) => `sqrt(max(x, ${zero(n)}))`,
    partials: (n) => [`select(${zero(n)}, ${c("0.5", n)} / max(v, ${c("1e-15", n)}), x > ${zero(n)})`],
  },
  log: {
    args: 1,
    value: (n) => `log(max(x, ${c("1e-30", n)}))`,
    partials: (n) => [`select(${zero(n)}, ${one(n)} / x, x > ${c("1e-30", n)})`],
  },

  add: { args: 2, value: () => "x + y", partials: (n) => [one(n), one(n)] },
  sub: { args: 2, value: () => "x - y", partials: (n) => [one(n), c("-1.0", n)] },
  mul: { args: 2, value: () => "x * y", partials: () => ["y", "x"] },
  // quotient form: (a' - q b') / b, which doesn't underflow the way b * b does
  div: { args: 2, value: () => "x / y", partials: (n) => [`${one(n)} / y`, "-v / y"] },
  // the Math node's Divide: a zero divisor is replaced by a constant, which has no derivative
  divsafe: {
    args: 2,
    pre: (n) => [`let yy = select(y, ${c("1e-30", n)}, y == ${zero(n)});`],
    value: () => "x / yy",
    partials: (n) => [`${one(n)} / yy`, `select(-v / yy, ${zero(n)}, y == ${zero(n)})`],
  },
  // atan2(y, x) with the arguments named x and y here: d/dx = y / r, d/dy = -x / r
  atan2: {
    args: 2,
    pre: (n) => [`let r = max(x * x + y * y, ${c("1e-30", n)});`],
    value: () => "atan2(x, y)",
    partials: () => ["y / r", "-x / r"],
  },
  min: { args: 2, value: () => "min(x, y)", partials: (n) => [pick("x < y", n), `${one(n)} - ${pick("x < y", n)}`] },
  max: { args: 2, value: () => "max(x, y)", partials: (n) => [pick("x > y", n), `${one(n)} - ${pick("x > y", n)}`] },
  step: { args: 2, value: () => "step(x, y)", partials: (n) => [zero(n), zero(n)] },
  pow: {
    args: 2,
    value: () => "pow(abs(x), y)",
    partials: (n) => [`select(y * v / x, ${zero(n)}, x == ${zero(n)})`, `v * log(max(abs(x), ${c("1e-30", n)}))`],
  },
  mod: {
    args: 2,
    value: (n) => `xm_mod${n}(x, y)`,
    partials: (n) => [`select(${one(n)}, ${zero(n)}, y == ${zero(n)})`, `select(-floor(x / y), ${zero(n)}, y == ${zero(n)})`],
  },

  // clamp(x, lo, hi) is min(max(x, lo), hi)
  clamp: {
    args: 3,
    pre: (n) => [`let m = max(x, y);`, `let inside = ${pick("m < z", n)};`],
    value: () => "min(m, z)",
    partials: (n) => [`${pick("x > y", n)} * inside`, `${pick("x <= y", n)} * inside`, `${one(n)} - inside`],
  },
  mix: { args: 3, value: () => "mix(x, y, z)", partials: (n) => [`${one(n)} - z`, "z", "y - x"] },
  // xm_smoothstep(e0, e1, x) with e0, e1, x named x, y, z; equal edges make it a step
  smoothstep: {
    args: 3,
    pre: (n) => [
      `let w = y - x;`,
      `let safe = select(w, ${one(n)}, w == ${zero(n)});`,
      `let tr = (z - x) / safe;`,
      `let t = clamp(tr, ${zero(n)}, ${one(n)});`,
      `let k = ${c("6.0", n)} * t * (${one(n)} - t) * ${pick(`(tr > ${zero(n)}) & (tr < ${one(n)}) & (w != ${zero(n)})`, n)} / safe;`,
    ],
    value: (n) => `xm_smoothstep${n}(x, y, z)`,
    // k is 0 wherever t != tr, and tr can be infinite there, so the partials use t
    partials: (n) => [`k * (t - ${one(n)})`, `-k * t`, "k"],
  },
};

export type DualRule = keyof typeof RULES;

export function hasRule(name: string): name is DualRule {
  return name in RULES;
}

function ruleFn(name: DualRule, n: number): string {
  const r = RULES[name];
  const names = ["x", "y", "z"].slice(0, r.args);
  const params = ["a", "b", "e"].slice(0, r.args);
  const D = `D${n}`;
  const body = [
    ...names.map((x, i) => `  let ${x} = ${params[i]}.v;`),
    ...(r.pre?.(n) ?? []).map((s) => `  ${s}`),
    `  let v = ${r.value(n)};`,
    ...r.partials(n).map((g, i) => `  let g${i} = ${g};`),
    `  return ${D}(v, ${columns(n, (k) => params.map((p, i) => `g${i} * ${p}.d[${k}]`).join(" + "))});`,
  ];
  return [`fn d${n}_${name}(${params.map((p) => `${p}: ${D}`).join(", ")}) -> ${D} {`, ...body, "}"].join("\n");
}

const dotT = (n: number, a: string, b: string) => (n === 1 ? `(${a} * ${b})` : `dot(${a}, ${b})`);

/** The other helpers: they change size, or aren't elementwise. */
const SPECIAL: Record<string, (n: number) => string> = {
  splat: (n) => `fn d${n}_splat(a: D1) -> D${n} {
  return D${n}(vec${n}f(a.v), ${columns(n, (k) => `vec${n}f(a.d[${k}])`)});
}`,
  length: (n) =>
    n === 1
      ? `fn d1_length(a: D1) -> D1 {\n  return d1_abs(a);\n}`
      : `fn d${n}_length(a: D${n}) -> D1 {
  let l = length(a.v);
  let u = select(vec${n}f(0.0), a.v / l, l > 0.0);
  return D1(l, vec3f(dot(u, a.d[0]), dot(u, a.d[1]), dot(u, a.d[2])));
}`,
  distance: (n) =>
    n === 1
      ? `fn d1_distance(a: D1, b: D1) -> D1 {\n  let r = d1_sub(a, b);\n  return D1(distance(a.v, b.v), sign(r.v) * r.d);\n}`
      : `fn d${n}_distance(a: D${n}, b: D${n}) -> D1 {
  let r = d${n}_length(d${n}_sub(a, b));
  return D1(distance(a.v, b.v), r.d);
}`,
  dot: (n) => `fn d${n}_dot(a: D${n}, b: D${n}) -> D1 {
  return D1(dot(a.v, b.v), vec3f(${[0, 1, 2].map((k) => `${dotT(n, `a.d[${k}]`, "b.v")} + ${dotT(n, "a.v", `b.d[${k}]`)}`).join(", ")}));
}`,
  cross: () => `fn d3_cross(a: D3, b: D3) -> D3 {
  return D3(cross(a.v, b.v), ${columns(3, (k) => `cross(a.d[${k}], b.v) + cross(a.v, b.d[${k}])`)});
}`,
  // xm_normalize scales by 1 / max(|v|, 1e-15); below that the scale is a constant
  normalize: (n) => `fn d${n}_normalize(a: D${n}) -> D${n} {
  let q = dot(a.v, a.v);
  let s = inverseSqrt(max(q, 1e-30));
  let u = a.v * s;
  let on = q > 1e-30;
  return D${n}(xm_normalize${n}(a.v), ${columns(n, (k) => `select(a.d[${k}] * s, s * (a.d[${k}] - u * dot(u, a.d[${k}])), on)`)});
}`,
  select: (n) => `fn d${n}_select(f: D${n}, t: D${n}, cond: bool) -> D${n} {
  return D${n}(select(f.v, t.v, cond), ${columns(n, (k) => `select(f.d[${k}], t.d[${k}], cond)`)});
}`,
  selectv: (n) => `fn d${n}_selectv(f: D${n}, t: D${n}, cond: vec${n}<bool>) -> D${n} {
  return D${n}(select(f.v, t.v, cond), ${columns(n, (k) => `select(f.d[${k}], t.d[${k}], cond)`)});
}`,
};

/** Helpers that SPECIAL ones call. */
const DEPENDS: Record<string, (n: number) => [string, number][]> = {
  length: (n) => (n === 1 ? [["abs", 1]] : []),
  distance: (n) => [["sub", n], ...(n === 1 ? [] : ([["length", n]] as [string, number][]))],
};

/**
 * Emits WGSL that works on dual numbers, adding each struct and helper it uses to the module
 * through the sink.
 */
export class DualWgsl {
  /** Whether anything read the local point's Jacobian, so the kernels must estimate it. */
  usesJacobian = false;

  constructor(private readonly sink: HelperSink) {}

  /** Makes struct Dn available; returns its name. */
  struct(n: number): string {
    this.sink(`dual_D${n}`, STRUCTS(n));
    return `D${n}`;
  }

  /** The dual of a plain value: its derivative is zero. */
  lift(expr: string, n: number): string {
    return `${this.struct(n)}(${expr}, ${derivType(n)}())`;
  }

  /** The dual of world position: its derivative is the identity. */
  position(expr: string): string {
    return `${this.struct(3)}(${expr}, mat3x3f(1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0))`;
  }

  /** The dual of the local point of ShadeInput si: its derivative is si.J. */
  local(si: string): string {
    this.usesJacobian = true;
    return `${this.struct(3)}(${si}.Plocal, ${si}.J)`;
  }

  /** Builds a Dn from WGSL for its value and each derivative column. */
  make(n: number, value: string, col: (k: number) => string): string {
    return `${this.struct(n)}(${value}, ${columns(n, col)})`;
  }

  /** A swizzle of the dual named t (a plain name, since it's repeated): .x, .xz, .zyx... */
  swizzle(t: string, comps: string): string {
    return this.make(comps.length, `${t}.v.${comps}`, (k) => `${t}.d[${k}].${comps}`);
  }

  /** vecNf built from dual pieces (plain names) whose sizes add up to n. */
  construct(n: number, parts: readonly string[]): string {
    const vec = `vec${n}f`;
    return this.make(n, `${vec}(${parts.map((p) => `${p}.v`).join(", ")})`, (k) => `${vec}(${parts.map((p) => `${p}.d[${k}]`).join(", ")})`);
  }

  /** The helper function for op at size n, added to the module with what it needs. */
  fn(op: string, n: number): string {
    const name = `d${n}_${op}`;
    this.struct(n);
    this.struct(1);
    if (hasRule(op)) {
      this.sink(name, ruleFn(op, n));
    } else if (op in SPECIAL) {
      for (const [dep, size] of DEPENDS[op]?.(n) ?? []) {
        this.fn(dep, size);
      }
      this.sink(name, SPECIAL[op](n));
    } else {
      throw new Error(`no dual helper "${op}"`);
    }
    return name;
  }

  call(op: string, n: number, ...args: string[]): string {
    return `${this.fn(op, n)}(${args.join(", ")})`;
  }

  /** A vec3f gradient with NaN and infinite components replaced by 0. */
  finite(grad: string): string {
    this.sink(
      "dual_finite",
      `// Gradients that overflowed (a product with an infinite value, a huge quotient) become 0.
fn d_finite3(g: vec3f) -> vec3f {
  let e = bitcast<vec3u>(g) & vec3u(0x7f800000u);
  return select(vec3f(0.0), g, e != vec3u(0x7f800000u));
}`
    );
    return `d_finite3(${grad})`;
  }
}
