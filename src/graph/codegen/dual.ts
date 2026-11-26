import type { nodegraph } from "../../pathux_core.js";
import { GraphFamily } from "../../core/document/families.js";
import { AppNode, familyAllows } from "../base.js";
import type { WireType } from "../sockets.js";
import type { Compiler } from "./compile.js";
import type { DualContext, EmitOutputs } from "./context.js";
import { DualWgsl } from "./dual_prelude.js";
import { fallback, type Scope } from "./scope.js";

type Node = nodegraph.Node;

/**
 * What a dual emission counts toward the size limits, as a multiple of its plain emission.
 * CLAUDENOTE: a first guess; calibrate it against measured compile times (plan 0008).
 */
export const DUAL_COST = 3;

/** The dual size of a numeric wire type, or undefined for one that has no dual. */
export function dualSize(type: string): 1 | 3 | undefined {
  switch (type as WireType) {
    case "float":
      return 1;
    case "vec3":
    case "color":
      return 3;
  }
  return undefined;
}

function numericOutputs(node: Node): boolean {
  return Object.values(node.outputs).every((s) => dualSize(s.type) !== undefined);
}

/**
 * The dual mode of the codegen (plan 0008): emits subtrees as dual numbers, for the gradients
 * nodes ask for through EmitContext.gradient.
 */
export class DualEmitter {
  readonly wgsl: DualWgsl;
  private readonly varyingMemo = new Map<Node, boolean>();
  private readonly varyingVisiting = new Set<Node>();

  constructor(private readonly c: Compiler) {
    this.wgsl = new DualWgsl((name, wgsl) => c.helpers.set(name, wgsl));
  }

  /** The dual of a plain value: a zero derivative. */
  lift(expr: string, type: string): string {
    const n = dualSize(type);
    return n === undefined ? expr : this.wgsl.lift(expr, n);
  }

  /** Whether node's value depends on the point, itself or through a linked input. */
  varying(node: Node, scope: Scope): boolean {
    const memo = this.varyingMemo.get(node);
    if (memo !== undefined) {
      return memo;
    }
    if (this.varyingVisiting.has(node) || !(node instanceof AppNode)) {
      return false;
    }
    this.varyingVisiting.add(node);
    let v = false;
    try {
      v = node.readsPoint(this.c.context(node, scope));
      for (const k in node.inputs) {
        const src = node.inputs[k].resolvedEdges()[0];
        if (v || src === undefined) {
          continue;
        }
        v = src.dir === "out" && this.varying(src.owningNode as Node, scope);
      }
    } finally {
      this.varyingVisiting.delete(node);
    }
    this.varyingMemo.set(node, v);
    return v;
  }

  /**
   * Marks the varying nodes that the gradients under output need, so that their values come
   * from their dual emission and their code runs once.
   */
  collect(output: Node, scope: Scope): void {
    const seen = new Set<Node>();
    const mark = (node: Node) => {
      if (scope.dualFirst.has(node) || !this.varying(node, scope) || !numericOutputs(node)) {
        return;
      }
      scope.dualFirst.add(node);
      for (const k in node.inputs) {
        const src = node.inputs[k].resolvedEdges()[0];
        if (src?.dir === "out") {
          mark(src.owningNode as Node);
        }
      }
    };
    const walk = (node: Node) => {
      if (seen.has(node)) {
        return;
      }
      seen.add(node);
      const wanted = node instanceof AppNode ? (node.constructor as typeof AppNode).gradientInputs : [];
      for (const k in node.inputs) {
        const src = node.inputs[k].resolvedEdges()[0];
        if (src?.dir !== "out") {
          continue;
        }
        if (wanted.includes(k)) {
          mark(src.owningNode as Node);
        }
        walk(src.owningNode as Node);
      }
    };
    walk(output);
  }

  /** The gradient of float input `name` of node, as vec3f WGSL. */
  gradient(node: Node, name: string, scope: Scope): string {
    if (scope.family !== GraphFamily.SHADER) {
      this.c.message(node, "Gradients are only available in materials so far");
      return "vec3f(0.0)";
    }
    const sock = node.inputs[name];
    if (sock === undefined || sock.type !== "float") {
      this.c.message(node, `Internal error: no float input "${name}" to take the gradient of`);
      return "vec3f(0.0)";
    }
    const src = sock.resolvedEdges()[0];
    if (src === undefined || src.dir === "in" || !this.varying(src.owningNode as Node, scope)) {
      return "vec3f(0.0)";
    }
    return this.wgsl.finite(`${this.input(node, name, scope)}.d`);
  }

  /** Input `name` of node as a dual of the socket's type. */
  input(node: Node, name: string, scope: Scope): string {
    const sock = node.inputs[name];
    const want = sock?.type ?? "float";
    if (sock === undefined || dualSize(want) === undefined) {
      this.c.message(node, `Internal error: input "${name}" has no dual`);
      return this.lift("0.0", "float");
    }
    const src = sock.resolvedEdges()[0];
    if (src === undefined || src.dir === "in" || !this.varying(src.owningNode as Node, scope)) {
      return this.lift(this.c.input(node, name, scope), want);
    }
    const expr = this.emit(src.owningNode as Node, scope)[src.name];
    if (expr === undefined || dualSize(src.type) === undefined) {
      this.c.message(node, `Input "${sock.defaultProp.uiname}" can't take a ${src.type} link here`);
      return this.lift(fallback(want, scope), want);
    }
    const from = dualSize(src.type)!;
    const to = dualSize(want)!;
    if (from === to) {
      return expr;
    }
    if (from === 1) {
      return this.wgsl.call("splat", to, expr);
    }
    this.c.message(node, `Input "${sock.defaultProp.uiname}" can't take a ${src.type} link`);
    return this.lift(fallback(want, scope), want);
  }

  /** Emits node in dual mode in scope, once; numeric outputs are duals. */
  emit(node: Node, scope: Scope): EmitOutputs {
    const memo = scope.dualMemo.get(node);
    if (memo !== undefined) {
      return memo;
    }

    let out: EmitOutputs | undefined;
    if (scope.dualVisiting.has(node)) {
      this.c.message(node, "This node is part of a cycle");
      out = {};
    } else if (
      node instanceof AppNode &&
      familyAllows((node.constructor as typeof AppNode).nodeFamily(), scope.family) &&
      this.varying(node, scope)
    ) {
      scope.dualVisiting.add(node);
      try {
        out = node.emitDual(this.context(node, scope));
      } catch (e) {
        this.c.message(node, `Internal error: ${(e as Error).message}`);
        out = {};
      } finally {
        scope.dualVisiting.delete(node);
      }
      if (out === undefined) {
        this.c.message(node, `${node.getUIName()} can't pass on a gradient, so gradients treat it as constant`, true);
      } else {
        scope.emissions += DUAL_COST;
      }
    }

    if (out === undefined) {
      // constant, or not differentiable: the plain value with a zero derivative
      const plain = this.c.emitPlain(node, scope);
      out = {};
      for (const k in node.outputs) {
        out[k] = this.lift(plain[k], node.outputs[k].type);
      }
    }
    for (const k in node.outputs) {
      const type = node.outputs[k].type;
      out[k] ??= this.lift(fallback(type, scope), type);
    }
    scope.dualMemo.set(node, out);
    return out;
  }

  private context(node: Node, scope: Scope): DualContext {
    const base = this.c.context(node, scope);
    return {
      ...base,
      input: (name) => this.input(node, name, scope),
      value: (name) => base.input(name),
      varying: (name) => {
        const src = node.inputs[name]?.resolvedEdges()[0];
        return src !== undefined && src.dir === "out" && this.varying(src.owningNode as Node, scope);
      },
      lift: (expr, type) => this.lift(expr, type),
      cost: (n) => {
        scope.emissions += n * DUAL_COST;
      },
      dual: this.wgsl,
    };
  }
}
