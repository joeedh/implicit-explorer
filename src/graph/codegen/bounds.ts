import { nodegraph } from "../../pathux_core.js";
import { GraphFamily } from "../../core/document/families.js";
import { AppNode } from "../base.js";
import type { EmitContext } from "./context.js";
import { readNodeProp } from "./readprop.js";
import type { Scope } from "./scope.js";

type Node = nodegraph.Node;

/**
 * What the codegen knows about how a number or vector changes over space (plan 0009, Bounds).
 * The thunks read props when the params upload, never per point, so a bound is one number for
 * the whole scene and changing a value never recompiles.
 */
export interface Bound {
  /** Whether the value can change from point to point. When false, the slope is 0. */
  readonly varies: boolean;
  /**
   * A slope bound: |v(a) − v(b)| ≤ L·|a − b|, where a and b are points of the scope the value
   * is computed in. Undefined when unknown.
   */
  readonly L?: () => number;
  /** A magnitude bound, |v| ≤ M (the length, for a vector). Undefined when unknown. */
  readonly M?: () => number;
  /**
   * The value itself, for a float the CPU knows (a constant or an unlinked input): exactly the
   * f32 the GPU computes, so a truncation or a cancellation comes out the same on both.
   */
  readonly exact?: () => number;
  /**
   * How far the GPU's value may be from exact. A GPU may fuse a multiply and an add, skipping one
   * rounding, which matters after a cancellation. Undefined means 0.
   */
  readonly err?: () => number;
}

/** A value about which nothing is known. */
export const UNKNOWN: Bound = { varies: true };

const ZERO = () => 0;
const SQRT3 = Math.sqrt(3);

/** A float or vector that doesn't change over space, read when the params upload. */
export function constantBound(get: () => unknown): Bound {
  // the GPU gets the f32 rounding of the value
  const exact = () => {
    const v = get();
    return typeof v === "number" ? Math.fround(v) : NaN;
  };
  const M = () => {
    const v = get();
    if (typeof v === "number") {
      return Math.abs(Math.fround(v));
    }
    if (v !== null && typeof v === "object" && "length" in v) {
      return Math.hypot(...Array.from(v as ArrayLike<number>, Math.fround));
    }
    return Infinity;
  };
  return { varies: false, L: ZERO, M, exact: typeof get() === "number" ? exact : undefined };
}

/** A value that doesn't change over space but whose size isn't known. */
export const STEADY: Bound = { varies: false, L: ZERO };

/** The spacing of f32 values at x. */
export function ulp(x: number): number {
  const a = Math.abs(Math.fround(x));
  if (!Number.isFinite(a)) {
    return Infinity;
  }
  return a === 0 ? 2 ** -149 : Math.max(2 ** (Math.floor(Math.log2(a)) - 23), 2 ** -149);
}

const F = Math.fround;
const ARITH = {
  "+": (x: number, y: number) => F(F(x) + F(y)),
  "-": (x: number, y: number) => F(F(x) - F(y)),
  "*": (x: number, y: number) => F(F(x) * F(y)),
  min: (x: number, y: number) => Math.min(F(x), F(y)),
  max: (x: number, y: number) => Math.max(F(x), F(y)),
};

/**
 * An operation on two known floats as the GPU computes it in f32, with its error bound: the
 * inputs' errors carried through, plus one rounding a fused multiply-add may skip.
 */
export function exactArith(kind: keyof typeof ARITH, a: Bound, b: Bound): Pick<Bound, "exact" | "err"> {
  const ax = a.exact;
  const bx = b.exact;
  if (ax === undefined || bx === undefined) {
    return {};
  }
  const ea = a.err ?? ZERO;
  const eb = b.err ?? ZERO;
  const fn = ARITH[kind];
  const exact = () => fn(ax(), bx());
  const err = () => {
    const [x, y, e1, e2] = [ax(), bx(), ea(), eb()];
    if (kind === "min" || kind === "max") {
      return Math.max(e1, e2);
    }
    const carried = kind === "*" ? Math.abs(x) * e2 + Math.abs(y) * e1 + e1 * e2 : e1 + e2;
    return carried + ulp(Math.max(Math.abs(x), Math.abs(y), Math.abs(x * y), Math.abs(exact())));
  };
  return { exact, err };
}

/** The least |v| can be on the GPU for a known float, 0 when it may be zero. */
export function exactLow(b: Bound): (() => number) | undefined {
  const { exact, err } = b;
  return exact && (() => Math.max(Math.abs(exact()) - (err?.() ?? 0), 0));
}

/** The most |v| can be on the GPU for a known float. */
export function exactHigh(b: Bound): (() => number) | undefined {
  const { exact, err } = b;
  return exact && (() => Math.abs(exact()) + (err?.() ?? 0));
}

/** Builds a varying bound; a missing L or M stays unknown. */
export function bound(L?: () => number, M?: () => number): Bound {
  return { varies: true, L, M };
}

/** Both thunks, or undefined when either is unknown. */
export function both<T>(a: (() => T) | undefined, b: (() => T) | undefined): [() => T, () => T] | undefined {
  return a !== undefined && b !== undefined ? [a, b] : undefined;
}

/** The slope bound of a · b: Ma·Lb + Mb·La, where a side that doesn't vary needs no M on the other. */
export function productSlope(a: Bound, b: Bound): (() => number) | undefined {
  const terms: (() => number)[] = [];
  for (const [x, y] of [
    [a, b],
    [b, a],
  ]) {
    if (!y.varies) {
      continue;
    }
    if (x.M === undefined || y.L === undefined) {
      return undefined;
    }
    const xm = x.M;
    const yl = y.L;
    terms.push(() => xm() * yl());
  }
  return () => terms.reduce((s, t) => s + t(), 0);
}

/** What a node's bounds() sees. */
export interface BoundContext {
  /** The bound of an input, coerced to the socket's type as the codegen coerces the value. */
  input(name: string): Bound;
  /** Whether an input has a source, with the same answer EmitContext.linked gives. */
  linked(name: string): boolean;
  /** A prop's value, read through group definitions. Call it inside a thunk for live values. */
  read(key: string): unknown;
}

/** A splat from float to vector multiplies both bounds by √3. */
function coerce(b: Bound, from: string, to: string): Bound {
  if (from !== "float" || (to !== "vec3" && to !== "color")) {
    return b;
  }
  const { L, M } = b;
  return {
    varies: b.varies,
    L: L === undefined ? undefined : () => SQRT3 * L(),
    M: M === undefined ? undefined : () => SQRT3 * M(),
  };
}

/** Whether input name of node has a source; a group default counts only when it's editable. */
export function isLinked(node: Node, name: string): boolean {
  const sock = node.inputs[name];
  return sock !== undefined && sock.resolvedEdges().some((src) => src.dir === "out" || sock.defaultIsEditable);
}

const NUMERIC = new Set(["float", "vec3", "color"]);

/**
 * Works out the bounds of the shape graph's values, once per node: they're the same in
 * every scope, since each is relative to its own scope's point.
 */
export class BoundTracker {
  private readonly memo = new Map<Node, Record<string, Bound>>();
  private readonly visiting = new Set<Node>();

  /** readsPoint needs an EmitContext; the compiler supplies one. */
  constructor(private readonly context: (node: Node, scope: Scope) => EmitContext) {}

  input(node: Node, name: string, scope: Scope): Bound {
    const sock = node.inputs[name];
    if (sock === undefined) {
      return UNKNOWN;
    }
    const src = sock.resolvedEdges()[0];
    if (src === undefined) {
      // an input without a default reads an empty value, or the node supplies its own
      return sock.useDefaultValue ? constantBound(() => readNodeProp(node, `in:${name}`)) : constantBound(() => 0);
    }
    if (src.dir === "in") {
      const owner = src.owningNode as Node;
      return coerce(constantBound(() => readNodeProp(owner, `in:${src.name}`)), src.type, sock.type);
    }
    const out = this.outputs(src.owningNode as Node, scope)[src.name] ?? UNKNOWN;
    return coerce(out, src.type, sock.type);
  }

  outputs(node: Node, scope: Scope): Record<string, Bound> {
    const memo = this.memo.get(node);
    if (memo !== undefined) {
      return memo;
    }
    if (this.visiting.has(node) || !(node instanceof AppNode)) {
      return {};
    }
    this.visiting.add(node);
    let out: Record<string, Bound> = {};
    try {
      const ctx: BoundContext = {
        input: (name) => this.input(node, name, scope),
        linked: (name) => isLinked(node, name),
        read: (key) => readNodeProp(node, key),
      };
      out = { ...node.bounds(ctx) };
      const missing = Object.keys(node.outputs).filter((k) => out[k] === undefined);
      if (missing.length > 0) {
        const generic = this.generic(node, scope, ctx);
        for (const k of missing) {
          out[k] = generic;
        }
      }
    } catch {
      out = {};
    } finally {
      this.visiting.delete(node);
    }
    this.memo.set(node, out);
    return out;
  }

  /** For a node without rules: steady when neither it nor any input changes over space. */
  private generic(node: AppNode, scope: Scope, ctx: BoundContext): Bound {
    if (node.readsPoint(this.context(node, scope))) {
      return UNKNOWN;
    }
    for (const [k, sock] of Object.entries(node.inputs)) {
      if (NUMERIC.has(sock.type) && ctx.input(k).varies) {
        return UNKNOWN;
      }
    }
    return STEADY;
  }

  /**
   * Warns about numeric inputs of a shape node that change over space when the node can't
   * follow them, so the shape may render with holes.
   */
  checkVarying(node: Node, scope: Scope, warn: (message: string) => void): void {
    if (scope.family !== GraphFamily.IMPLICIT || !(node instanceof AppNode)) {
      return;
    }
    if (!Object.values(node.outputs).some((s) => s.type === "sdf")) {
      return;
    }
    for (const [k, sock] of Object.entries(node.inputs)) {
      if (NUMERIC.has(sock.type) && !node.takesVarying(k) && isLinked(node, k) && this.input(node, k, scope).varies) {
        warn(`${sock.defaultProp.uiname || k} changes from point to point, which this node can't follow, so the shape may show holes`);
      }
    }
  }
}

/** Replaces a non-finite or negative bound with a huge one, so the march slows instead of breaking. */
export function safeBound(x: number): number {
  return Number.isFinite(x) && x >= 0 ? x : 1e30;
}
