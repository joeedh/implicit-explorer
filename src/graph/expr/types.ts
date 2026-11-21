/** A source range in the script, as character offsets [start, end). */
export interface Range {
  start: number;
  end: number;
}

export interface ExprError {
  message: string;
  range: Range;
  /** Warnings don't stop compilation. */
  warning?: boolean;
}

/**
 * A value type. `num` is f32 or vecNf, `bool` is bool or vecNb, `sdf` is a callable
 * distance field input, used only as `s(q)`.
 */
export type ExprType = { kind: "num" | "bool"; size: 1 | 2 | 3 | 4 } | { kind: "sdf" };

export const F32: ExprType = { kind: "num", size: 1 };
export const VEC3: ExprType = { kind: "num", size: 3 };
export const BOOL: ExprType = { kind: "bool", size: 1 };

export function vecType(kind: "num" | "bool", size: number): ExprType {
  return { kind, size: size as 1 | 2 | 3 | 4 };
}

export function sameType(a: ExprType, b: ExprType): boolean {
  if (a.kind === "sdf" || b.kind === "sdf") {
    return a.kind === b.kind;
  }
  return a.kind === b.kind && a.size === b.size;
}

/** The WGSL spelling of a value type. */
export function wgslTypeName(t: ExprType): string {
  if (t.kind === "sdf") {
    return "SdfHit";
  }
  if (t.kind === "num") {
    return t.size === 1 ? "f32" : `vec${t.size}f`;
  }
  return t.size === 1 ? "bool" : `vec${t.size}<bool>`;
}

/** The name the language uses in error messages. */
export function typeLabel(t: ExprType): string {
  if (t.kind === "sdf") {
    return "shape";
  }
  if (t.kind === "num") {
    return t.size === 1 ? "float" : `vec${t.size}`;
  }
  return t.size === 1 ? "bool" : `bvec${t.size}`;
}
