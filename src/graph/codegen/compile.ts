import { nodegraph } from "../../pathux_core.js";
import { GraphFamily } from "../../core/document/families.js";
import { AppNode, familyAllows } from "../base.js";
import { coerceWgsl, WGSL_TYPE, type WireType } from "../sockets.js";
import type { EmitContext, EmitOutputs } from "./context.js";
import { prelude } from "./prelude.js";
import { counterpart, readNodeProp } from "./readprop.js";
import { BoundTracker, isLinked, UNKNOWN } from "./bounds.js";
import { DualEmitter } from "./dual.js";
import { fallback, Scope, type Line } from "./scope.js";

type Node = nodegraph.Node;
type Graph = nodegraph.Graph;

/** Expanded-size thresholds, in node emissions summed over the inlined call tree. */
export const SIZE_WARN = 600;
export const SIZE_LIMIT = 3000;

/** One block of the params buffer, rebound to the current Node objects on every compile. */
export interface ParamSlot {
  node: Node;
  /** The prop or socket default this slot carries; absent on a packed slot. */
  key?: string;
  /** Index of the first vec4f. */
  offset: number;
  /** Number of vec4f. */
  width: number;
  pack?: () => number[];
}

export interface NodeMessage {
  /** Undefined for a message about the graph as a whole. */
  node: Node | undefined;
  message: string;
  warning: boolean;
}

export interface CompiledScene {
  /** The module fragment; see prelude() for what the renderer must declare. */
  wgsl: string;
  /** Changes exactly when wgsl does; the renderer rebuilds pipelines only then. */
  hash: string;
  slots: ParamSlot[];
  /** Length of the params buffer in vec4f. */
  paramCount: number;
  messages: NodeMessage[];
  /** The shape's node emissions summed over the inlined call tree; what compile time grows with. */
  expandedSize: number;
  /** The materials' node emissions, including any dropped for size. */
  materialSize: number;
  /** Whether some surface scatters light under it: the path tracer needs its random walk. */
  subsurface: boolean;
  /** True when the scene was over SIZE_LIMIT and the shape was replaced with an empty one. */
  refused: boolean;
  /** For each 1-based line of wgsl, the node that emitted it. */
  lineNodes: (Node | undefined)[];
}

export interface SceneInput {
  implicitGraph: Graph;
  materials: readonly { id: number; graph: Graph; name?: string }[];
  /** The material an unknown id shades with; defaults to the first. */
  defaultMaterialId?: number;
}

function toNumbers(v: unknown): number[] {
  if (typeof v === "number") {
    return [v];
  }
  if (typeof v === "boolean") {
    return [v ? 1 : 0];
  }
  if (v !== null && typeof v === "object" && "length" in v) {
    return Array.from(v as ArrayLike<number>);
  }
  return [0];
}

const SWIZZLE = ["", ".x", ".xy", ".xyz", ""];

/** 53-bit string hash (cyrb53); only needs to change when the text does. */
export function hashText(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

export class Compiler {
  readonly dual: DualEmitter = new DualEmitter(this);
  readonly bounds: BoundTracker = new BoundTracker((node, scope) => this.context(node, scope));
  readonly slots: ParamSlot[] = [];
  readonly messages: NodeMessage[] = [];
  private readonly slotIndex = new Map<Node, Map<string, ParamSlot>>();
  private readonly domainScopes = new Map<Node, Map<string, Scope>>();
  private readonly building = new Set<Scope>();
  /** Domain scopes in creation order; callees are always created before they're finished. */
  readonly scopes: Scope[] = [];
  /** Chunks asked for by EmitContext.helper. */
  readonly helpers = new Map<string, string>();
  /** Whether any node called EmitContext.scalesDistance. */
  scaled = false;
  /** Whether any node called EmitContext.usesSubsurface. */
  subsurface = false;
  paramCount = 0;
  private counter = 0;

  constructor(readonly materialIds: ReadonlySet<number>) {}

  message(node: Node | undefined, message: string, warning = false) {
    if (!this.messages.some((m) => m.node === node && m.message === message)) {
      this.messages.push({ node, message, warning });
    }
  }

  fresh(hint: string): string {
    return `${hint}${this.counter++}`;
  }

  /** The params-buffer WGSL for a prop or socket default of node. */
  param(node: Node, key: string): string {
    let byKey = this.slotIndex.get(node);
    if (byKey === undefined) {
      byKey = new Map();
      this.slotIndex.set(node, byKey);
    }
    let slot = byKey.get(key);
    if (slot === undefined) {
      slot = { node, key, offset: this.paramCount, width: 1 };
      this.paramCount++;
      this.slots.push(slot);
      byKey.set(key, slot);
    }
    const n = Math.min(toNumbers(readNodeProp(node, key)).length, 4);
    return `params[${slot.offset}]${SWIZZLE[n]}`;
  }

  packed(node: Node, width: number, pack: () => number[]): number {
    const slot: ParamSlot = { node, offset: this.paramCount, width, pack };
    this.paramCount += width;
    this.slots.push(slot);
    return slot.offset;
  }

  /** WGSL for input `name` of node, evaluated in scope and coerced to the socket's type. */
  input(node: Node, name: string, scope: Scope): string {
    const sock = node.inputs[name];
    if (sock === undefined) {
      this.message(node, `Internal error: no input "${name}"`);
      return "0.0";
    }
    const want = sock.type;
    const sources = sock.resolvedEdges();
    if (sources.length > 1) {
      this.message(node, `Input "${sock.defaultProp.uiname}" has several links; only one is used`, true);
    }
    const src = sources[0];

    if (src === undefined) {
      return sock.useDefaultValue ? this.param(node, `in:${name}`) : fallback(want, scope);
    }

    let expr: string | undefined;
    if (src.dir === "in") {
      // a group boundary default standing in for a link that was never made
      expr = this.param(src.owningNode as Node, `in:${src.name}`);
    } else {
      const outs = this.emitNode(src.owningNode as Node, scope);
      expr = outs[src.name];
      if (expr === undefined) {
        this.message(src.owningNode as Node, `Internal error: no code for output "${src.name}"`);
        return fallback(want, scope);
      }
    }

    const coerced = coerceWgsl(expr, src.type, want);
    if (coerced === undefined) {
      this.message(node, `Input "${sock.defaultProp.uiname}" can't take a ${src.type} link`);
      return fallback(want, scope);
    }
    return coerced;
  }

  /** The node's outputs as plain WGSL; a node some gradient needs comes from its dual emission. */
  emitNode(node: Node, scope: Scope): EmitOutputs {
    if (!scope.memo.has(node) && scope.dualFirst.has(node)) {
      const dual = this.dual.emit(node, scope);
      // a node emitted plainly to lift it already has its plain outputs
      if (!scope.memo.has(node)) {
        const out: EmitOutputs = {};
        for (const k in dual) {
          out[k] = `${dual[k]}.v`;
        }
        scope.memo.set(node, out);
      }
    }
    return this.emitPlain(node, scope);
  }

  /** Emits node in plain mode in scope, once. */
  emitPlain(node: Node, scope: Scope): EmitOutputs {
    const memo = scope.memo.get(node);
    if (memo !== undefined) {
      return memo;
    }

    let out: EmitOutputs = {};
    if (scope.visiting.has(node)) {
      this.message(node, "This node is part of a cycle");
    } else if (!(node instanceof AppNode)) {
      this.message(node, `"${node.def.typeName}" can't be used in this graph`);
    } else if (!familyAllows((node.constructor as typeof AppNode).nodeFamily(), scope.family)) {
      this.message(node, `${node.getUIName()} belongs in the ${(node.constructor as typeof AppNode).nodeFamily()} graph`);
    } else {
      scope.visiting.add(node);
      try {
        out = node.emit(this.context(node, scope));
      } catch (e) {
        this.message(node, `Internal error: ${(e as Error).message}`);
        out = {};
      } finally {
        scope.visiting.delete(node);
      }
    }

    for (const k in node.outputs) {
      out[k] ??= fallback(node.outputs[k].type, scope);
    }
    this.bounds.checkVarying(node, scope, (m) => this.message(node, m, true));
    scope.memo.set(node, out);
    scope.emissions++;
    return out;
  }

  /** The function evaluating input `name` of a node at an arbitrary point. */
  private domainScope(node: Node, name: string): Scope | undefined {
    let byInput = this.domainScopes.get(node);
    if (byInput === undefined) {
      byInput = new Map();
      this.domainScopes.set(node, byInput);
    }
    const existing = byInput.get(name);
    if (existing !== undefined) {
      return this.building.has(existing) ? undefined : existing;
    }

    const fname = this.fresh("s_");
    const type = (node.inputs[name]?.type ?? "sdf") as WireType;
    const scope = new Scope(fname, `fn ${fname}(p: vec3f) -> ${WGSL_TYPE[type]}`, GraphFamily.IMPLICIT, type);
    byInput.set(name, scope);
    this.building.add(scope);
    scope.result = this.input(node, name, scope);
    this.building.delete(scope);
    this.scopes.push(scope);
    return scope;
  }

  context(node: Node, scope: Scope): EmitContext {
    const line = (text: string) => scope.lines.push({ text, node });
    return {
      family: scope.family,
      p: scope.p,
      si: "si",
      input: (name) => this.input(node, name, scope),
      linked: (name) => isLinked(node, name),
      param: (key) => this.param(node, key),
      packed: (width, pack) => this.packed(node, width, pack),
      read: (key) => readNodeProp(node, key),
      constant: (key) => readNodeProp(node, key),
      temp: (expr) => {
        const name = this.fresh("t");
        line(`let ${name} = ${expr};`);
        return name;
      },
      sdfAt: (input, point) => {
        if (scope.family !== GraphFamily.IMPLICIT) {
          this.message(node, "Shapes can only be evaluated in the implicit graph");
          return this.fresh("bad");
        }
        const callee = this.domainScope(node, input);
        const name = this.fresh("h");
        if (callee === undefined) {
          this.message(node, "This node is part of a cycle");
          line(`let ${name} = sdf_empty(${point});`);
        } else {
          scope.calls.push(callee);
          line(`let ${name} = ${callee.name}(${point});`);
        }
        return name;
      },
      inputFunction: (input) => {
        if (scope.family !== GraphFamily.IMPLICIT) {
          return undefined;
        }
        const callee = this.domainScope(node, input);
        if (callee !== undefined) {
          scope.calls.push(callee);
        }
        return callee?.name;
      },
      uniqueName: (hint) => this.fresh(hint),
      line,
      helper: (name, wgsl) => this.helpers.set(name, wgsl),
      cost: (n) => {
        scope.emissions += n;
      },
      scalesDistance: () => {
        this.scaled = true;
      },
      usesSubsurface: () => {
        this.subsurface = true;
      },
      gradient: (name) => this.dual.gradient(node, name, scope),
      bound: (name) => (scope.family === GraphFamily.IMPLICIT ? this.bounds.input(node, name, scope) : UNKNOWN),
      materialIds: this.materialIds,
      error: (message) => this.message(node, message),
      warn: (message) => this.message(node, message, true),
    };
  }
}

/** Output nodes of family at a graph's top level; ones nested in groups are flagged. */
function findOutput(c: Compiler, graph: Graph, family: GraphFamily, label: string): Node | undefined {
  const isOutput = (n: Node) => (n.constructor as typeof AppNode).outputOf === family;
  const top = [...graph.nodes].filter(isOutput).sort((a, b) => String(a.id).localeCompare(String(b.id)));

  for (const n of graph.sort().order.concat(graph.sort().cycles.flat())) {
    if (isOutput(n) && n.graph !== graph) {
      c.message(n, "Output nodes inside a group are ignored", true);
    }
  }
  if (top.length === 0) {
    c.message(undefined, `The ${label} has no Output node`, true);
    return undefined;
  }
  for (const extra of top.slice(1)) {
    c.message(extra, "Only one Output node is used; this one is ignored", true);
  }
  return top[0];
}

/**
 * Whether a group instance has its definition. An instance copied along with the group around it
 * is never bound to one itself, so the instance it was copied from decides.
 */
function isResolved(n: nodegraph.GroupNode): boolean {
  if (n.definition !== undefined) {
    return true;
  }
  const source = counterpart(n);
  return source instanceof nodegraph.GroupNode && isResolved(source);
}

function warnUnresolved(c: Compiler, graph: Graph, depth = 0) {
  for (const n of graph.nodes) {
    if (n instanceof nodegraph.GroupNode && depth < 32) {
      if (n.ref !== "" && !isResolved(n)) {
        c.message(n, `Group "${n.ref}" didn't load; using the copy saved in this instance`, true);
      }
      warnUnresolved(c, n.subgraph, depth + 1);
    }
  }
}

function expandedSize(scope: Scope, memo: Map<Scope, number>): number {
  let size = memo.get(scope);
  if (size === undefined) {
    size = scope.emissions;
    for (const callee of scope.calls) {
      size += expandedSize(callee, memo);
    }
    memo.set(scope, size);
  }
  return size;
}

interface MaterialScope {
  scope: Scope;
  label: string;
  output: Node | undefined;
}

/** Replaces the largest materials with a plain one until the rest fit; returns the total before. */
function limitMaterials(c: Compiler, materials: readonly MaterialScope[]): number {
  const total = materials.reduce((sum, m) => sum + m.scope.emissions, 0);
  let left = total;
  for (const m of [...materials].sort((a, b) => b.scope.emissions - a.scope.emissions)) {
    if (left <= SIZE_LIMIT) {
      break;
    }
    const n = m.scope.emissions;
    left -= n;
    m.scope.lines.length = 0;
    m.scope.result = "surface_default(si.N)";
    // the node message only shows while this material is on screen, so the graph gets one too
    const why = `too large to compile (${n} steps; all materials together are limited to ${SIZE_LIMIT}), so it's drawn plain gray`;
    c.message(m.output, `This material is ${why}`);
    c.message(undefined, `The ${m.label} is ${why}`);
  }
  if (left === total && total > SIZE_WARN) {
    c.message(undefined, `The materials are large (${total} steps) and may take several seconds to compile`, true);
  }
  return total;
}

/**
 * Compiles the implicit graph and every material into one WGSL module fragment. It is
 * cheap enough to run whenever the renderer checks for changes: it rebinds the param slots
 * to the current Node objects, and the hash tells the renderer whether the code changed.
 */
export function compileScene(input: SceneInput): CompiledScene {
  const c = new Compiler(new Set(input.materials.map((m) => m.id)));

  warnUnresolved(c, input.implicitGraph);
  const root = new Scope("sdf_root", "fn sdf_root(p: vec3f) -> SdfHit", GraphFamily.IMPLICIT, "sdf");
  const out = findOutput(c, input.implicitGraph, GraphFamily.IMPLICIT, "implicit graph");
  root.result = out !== undefined ? c.emitNode(out, root).result : "sdf_empty(p)";

  const materials: MaterialScope[] = [];
  for (const m of input.materials) {
    warnUnresolved(c, m.graph);
    const scope = new Scope(`material_${m.id}`, `fn material_${m.id}(si: ShadeInput) -> Surface`, GraphFamily.SHADER, "surface");
    const label = m.name !== undefined ? `material "${m.name}"` : `material ${m.id}`;
    const mout = findOutput(c, m.graph, GraphFamily.SHADER, label);
    if (mout !== undefined) {
      c.dual.collect(mout, scope);
    }
    scope.result = mout !== undefined ? c.emitNode(mout, scope).result : "surface_default(si.N)";
    materials.push({ scope, label, output: mout });
  }

  const size = expandedSize(root, new Map());
  const materialSize = limitMaterials(c, materials);

  let refused = false;
  let functions = [...c.scopes, root];
  if (size > SIZE_LIMIT) {
    refused = true;
    c.message(out, `This shape is too large to compile (${size} steps, limit ${SIZE_LIMIT}); simplify it or share repeated parts`);
    root.lines.length = 0;
    root.result = "sdf_empty(p)";
    functions = [root];
  } else if (size > SIZE_WARN) {
    c.message(out, `This shape is large (${size} steps) and may take several seconds to compile`, true);
  }
  functions.push(...materials.map((m) => m.scope));

  // sorted, so the order nodes are visited in doesn't change the hash
  const helpers = [...c.helpers].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, wgsl]) => wgsl);
  const lines: Line[] = [prelude(c.scaled, c.dual.wgsl.usesJacobian, c.subsurface), ...helpers]
    .join("\n")
    .split("\n")
    .map((text) => ({ text, node: undefined }));
  for (const f of functions) {
    lines.push({ text: `${f.header} {`, node: undefined });
    for (const l of f.lines) {
      lines.push({ text: `  ${l.text}`, node: l.node });
    }
    lines.push({ text: `  return ${f.result};`, node: undefined }, { text: "}", node: undefined }, { text: "", node: undefined });
  }

  const defaultId = input.defaultMaterialId ?? input.materials[0]?.id;
  lines.push({ text: "fn eval_material(id: u32, si: ShadeInput) -> Surface {", node: undefined });
  lines.push({ text: "  switch id {", node: undefined });
  for (const m of input.materials) {
    if (m.id !== defaultId) {
      lines.push({ text: `    case ${m.id}u: { return material_${m.id}(si); }`, node: undefined });
    }
  }
  const dflt = defaultId !== undefined ? `material_${defaultId}(si)` : "surface_default(si.N)";
  lines.push({ text: `    default: { return ${dflt}; }`, node: undefined }, { text: "  }", node: undefined }, { text: "}", node: undefined });

  const wgsl = lines.map((l) => l.text).join("\n") + "\n";
  return {
    wgsl,
    hash: hashText(wgsl),
    slots: c.slots,
    paramCount: c.paramCount,
    messages: c.messages,
    expandedSize: size,
    materialSize,
    subsurface: c.subsurface,
    refused,
    lineNodes: [undefined, ...lines.map((l) => l.node)],
  };
}

/** Fills out (4 floats per vec4f) with the current value of every slot. */
export function writeParams(scene: CompiledScene, out: Float32Array): void {
  for (const slot of scene.slots) {
    const values = slot.pack !== undefined ? slot.pack() : toNumbers(readNodeProp(slot.node, slot.key!));
    const base = slot.offset * 4;
    const n = Math.min(values.length, slot.width * 4);
    for (let i = 0; i < slot.width * 4; i++) {
      out[base + i] = i < n ? values[i] : 0;
    }
  }
}

