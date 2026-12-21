import type { GraphFamily } from "../../core/document/families.js";
import type { WireType } from "../sockets.js";
import type { Bound } from "./bounds.js";
import type { DualWgsl } from "./dual_prelude.js";

/** WGSL for each output socket, keyed by socket name. */
export type EmitOutputs = Record<string, string>;

/**
 * What a node's emit() sees. All WGSL it receives is a plain name or a parenthesized
 * expression, so it can be dropped into larger expressions without further quoting.
 */
export interface EmitContext {
  readonly family: GraphFamily;

  /** The point under evaluation (vec3f) in implicit graphs. */
  readonly p: string;

  /** The ShadeInput variable in shader graphs. */
  readonly si: string;

  /**
   * The value of an input socket as WGSL of the socket's own type: the linked source,
   * coerced; or the socket's default, as a live parameter; or an empty shape for an
   * unlinked shape input.
   */
  input(name: string): string;

  /**
   * Whether an input has a source; an unlinked one reads its default. An input whose default
   * isn't editable doesn't count a group boundary's default as a source.
   */
  linked(name: string): boolean;

  /** A numeric prop (by key) as a live parameter: f32, vec3f or vec4f WGSL. */
  param(key: string): string;

  /**
   * A block of `width` vec4f parameters computed on the CPU by pack(), which runs on every
   * upload and must return width * 4 numbers. Returns the index of the first vec4f.
   */
  packed(width: number, pack: () => number[]): number;

  /** A prop's current value, read through group definitions. For pack() and constants. */
  read(key: string): unknown;

  /**
   * A prop whose value changes the generated code (an enum choosing a code path). The
   * value ends up in the WGSL text, so changing it recompiles.
   */
  constant(key: string): unknown;

  /** Binds expr to a new variable in the current function and returns its name. */
  temp(expr: string): string;

  /**
   * Evaluates a shape input at another point. The subtree feeding it is emitted once, in its
   * own function; this returns the SdfHit variable for the call.
   */
  sdfAt(input: string, point: string): string;

  /**
   * The name of a WGSL function `(p: vec3f) -> T` that evaluates input `name` at any point, for
   * a node that needs it only on some paths. Its subtree is emitted there once. Undefined
   * outside the implicit graph, or in a cycle.
   */
  inputFunction(name: string): string | undefined;

  /** Assigns a unique WGSL name for this emission, for lets the node writes itself. */
  uniqueName(hint: string): string;

  /** Appends a statement to the current function. */
  line(stmt: string): void;

  /**
   * Adds a WGSL chunk (functions, constants) to the module, once however many nodes ask for
   * it under the same name.
   */
  helper(name: string, wgsl: string): void;

  /**
   * Adds n emissions to the size estimate, for a node whose code costs more to compile than
   * an ordinary one. A unit is about 1.7 ms (plan 0004).
   */
  cost(n: number): void;

  /**
   * Says this node's distance is smaller than its real one, to keep it safe to march, so
   * SdfHit.near differs from d. The combine operators only track near in scenes that say so.
   */
  scalesDistance(): void;

  /**
   * Says this node's surface may scatter light under it, so the path tracer compiles in its
   * random walk. A node calls it when its subsurface weight is linked or above 0.
   */
  usesSubsurface(): void;

  /**
   * The gradient of float input `name` with respect to world position, as vec3f WGSL. The
   * input's subtree is emitted in dual mode (plan 0008), and a constant one gives a zero
   * vector. Only shader graphs support it so far. A node that calls it lists the input in its
   * class's gradientInputs.
   */
  gradient(name: string): string;

  /**
   * How float or vector input `name` changes over space: its slope and magnitude bounds, read
   * on the CPU (plan 0009). Meaningful in the implicit graph; a shader graph's are unknown.
   */
  bound(name: string): Bound;

  /** The ids of the document's materials. */
  readonly materialIds: ReadonlySet<number>;

  error(message: string): void;
  warn(message: string): void;
}

/**
 * What a node's emitDual() sees. Inputs come as dual numbers (Dn structs, see dual_prelude.ts),
 * and the node returns a dual for each numeric output.
 */
export interface DualContext extends EmitContext {
  /** The input as a dual number: D1 for a float, D3 for a vector or color. */
  input(name: string): string;

  /** The input's plain value, for inputs the node treats as constant. */
  value(name: string): string;

  /** Whether the input changes over space, for a node that warns when it treats one as constant. */
  varying(name: string): boolean;

  /** The dual of a plain value of a wire type, with a zero derivative. */
  lift(expr: string, type: WireType): string;

  /** Dual helpers and structs. */
  readonly dual: DualWgsl;
}
