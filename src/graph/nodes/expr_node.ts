import { FloatProperty, StringProperty, nodegraph, nstructjs, type StructReader } from "../../pathux_core.js";
import { GraphFamily } from "../../core/document/families.js";
import { AppNode, type NodeFamily } from "../base.js";
import { bound, STEADY, UNKNOWN, type Bound, type BoundContext } from "../codegen/bounds.js";
import type { DualContext, EmitContext, EmitOutputs } from "../codegen/context.js";
import { programBound } from "../expr/bounds.js";
import {
  checkScript,
  describeOffset,
  emitDualProgram,
  emitProgram,
  referencedNames,
  F32,
  nameProblem,
  VEC3,
  type ExprType,
  type ScriptResult,
} from "../expr/index.js";
import { APP_SOCKETS, canCoerceWire, type WireType } from "../sockets.js";

export interface ExprInput {
  name: string;
  type: WireType;
}

const EXPR_TYPE: Partial<Record<WireType, ExprType>> = {
  float: F32,
  vec3: VEC3,
  color: VEC3,
  sdf: { kind: "sdf" },
};

/** Built-in variables of each family, as WGSL given the emit context. */
const BUILTIN_VARS: Record<GraphFamily, Record<string, (ctx: EmitContext) => string>> = {
  [GraphFamily.IMPLICIT]: { p: (ctx) => ctx.p },
  [GraphFamily.SHADER]: {
    P: (ctx) => `${ctx.si}.P`,
    Plocal: (ctx) => `${ctx.si}.Plocal`,
    N: (ctx) => `${ctx.si}.N`,
    V: (ctx) => `${ctx.si}.V`,
  },
};

/** Socket types each family's expressions may use, for inputs and for the output. */
export const EXPR_TYPES: Record<GraphFamily, WireType[]> = {
  [GraphFamily.IMPLICIT]: ["float", "vec3", "color", "sdf"],
  [GraphFamily.SHADER]: ["float", "vec3", "color"],
};

/** Why a spec is unusable, or undefined when it's fine. */
export function specProblem(family: GraphFamily, inputs: readonly ExprInput[], outputType: string): string | undefined {
  const taken = new Set(Object.keys(BUILTIN_VARS[family]));
  for (const input of inputs) {
    const problem = nameProblem(input.name, taken);
    if (problem !== undefined) {
      return problem;
    }
    if (!EXPR_TYPES[family].includes(input.type)) {
      return `Inputs here can't be of type ${input.type}`;
    }
    taken.add(input.name);
  }
  if (!EXPR_TYPES[family].includes(outputType as WireType)) {
    return `The output can't be of type ${outputType}`;
  }
  return undefined;
}

const scriptCache = new Map<string, ScriptResult>();

function checkCached(script: string, vars: Map<string, ExprType>): ScriptResult {
  const key = `${script}\0${[...vars].map(([k, t]) => `${k}:${JSON.stringify(t)}`).join(",")}`;
  let res = scriptCache.get(key);
  if (res === undefined) {
    if (scriptCache.size > 256) {
      scriptCache.clear();
    }
    res = checkScript(script, vars);
    scriptCache.set(key, res);
  }
  return res;
}

function makeSocket(type: WireType, dir: nodegraph.SocketDir, name: string): nodegraph.NodeSocketBase {
  const desc = dir === "in" ? `The script reads this input as "${name}"` : "The script's result";
  return new APP_SOCKETS[type](dir, { uiName: name, description: desc });
}

/**
 * A node whose inputs, output type and code the user writes. The sockets come from the
 * spec rather than graphDef, so they are rebuilt by applySpec and on load. Subclasses fix
 * the family and the defaults.
 */
export class ExprNodeBase extends AppNode {
  static STRUCT = nstructjs.inlineRegister(
    this,
    `
implicit.ExprNodeBase {
  inputSpec  : string | JSON.stringify(this.inputSpec);
  outputType : string;
}
`
  );

  static family: GraphFamily = GraphFamily.IMPLICIT;
  static override listed = false;

  static override nodeFamily(): NodeFamily {
    return this.family;
  }

  inputSpec: ExprInput[] = [];
  outputType: WireType = "float";

  get family(): GraphFamily {
    return (this.constructor as typeof ExprNodeBase).family;
  }

  /**
   * Replaces the inputs and output. A socket that keeps its name and type keeps its links;
   * one whose type changes keeps each link the new type still accepts.
   */
  applySpec(inputs: readonly ExprInput[], outputType: WireType): void {
    const graph = this.graph;
    const oldInputs = this.inputs;
    const nextInputs: nodegraph.Sockets = {};

    for (const spec of inputs) {
      const old = oldInputs[spec.name];
      if (old !== undefined && old.type === spec.type) {
        old.orphaned = false;
        nextInputs[spec.name] = old;
        continue;
      }
      const sock = this._adoptSocket(spec.name, makeSocket(spec.type, "in", spec.name), "in");
      nextInputs[spec.name] = sock;
      if (old !== undefined) {
        for (const src of [...old.edges]) {
          graph?.disconnect(src, old);
          if (graph !== undefined && canCoerceWire(src.type, spec.type)) {
            graph.connect(src, sock);
          }
        }
      }
    }
    for (const k in oldInputs) {
      if (nextInputs[k] !== oldInputs[k]) {
        for (const src of [...oldInputs[k].edges]) {
          graph?.disconnect(src, oldInputs[k]);
        }
      }
    }
    this.inputs = nextInputs;

    const oldOut = this.outputs.result as nodegraph.NodeSocketBase | undefined;
    if (oldOut === undefined || oldOut.type !== outputType) {
      const sock = this._adoptSocket("result", makeSocket(outputType, "out", "Result"), "out");
      const targets = oldOut !== undefined ? [...oldOut.edges] : [];
      for (const dst of targets) {
        graph?.disconnect(oldOut!, dst);
      }
      this.outputs = { result: sock };
      for (const dst of targets) {
        if (graph !== undefined && canCoerceWire(outputType, dst.type)) {
          graph.connect(sock, dst);
        }
      }
    } else {
      oldOut.orphaned = false;
    }

    this.inputSpec = inputs.map((i) => ({ ...i }));
    this.outputType = outputType;
    graph?.flagSortDirty();
    this.flagDirty();
  }

  override loadSTRUCT(reader: StructReader<this>): void {
    super.loadSTRUCT(reader);
    let spec: unknown;
    try {
      spec = JSON.parse(this.inputSpec as unknown as string);
    } catch {
      spec = [];
    }
    this.inputSpec = Array.isArray(spec)
      ? (spec as ExprInput[]).filter((s) => typeof s?.name === "string" && s.type in APP_SOCKETS)
      : [];
    // The file's sockets were kept as orphans, since graphDef declares none; adopt them.
    this.applySpec(this.inputSpec, this.outputType in APP_SOCKETS ? this.outputType : "float");
  }

  /** The checked script and its result size, or a message saying why it can't be used. */
  private checked(ctx: EmitContext): { res: ScriptResult; size: number } | string {
    return this.checkedScript(String(ctx.constant("script") ?? ""));
  }

  private checkedScript(script: string): { res: ScriptResult; size: number } | string {
    const types = new Map<string, ExprType>();
    for (const k in BUILTIN_VARS[this.family]) {
      types.set(k, VEC3);
    }
    for (const spec of this.inputSpec) {
      types.set(spec.name, EXPR_TYPE[spec.type] ?? F32);
    }

    const res = checkCached(script, types);
    if (res.resultType === undefined || res.resultType.kind !== "num") {
      const e = res.errors[0];
      return e !== undefined ? `${e.message} (${describeOffset(script, e.range.start)})` : "The script's result must be a number or vector";
    }

    const out = this.outputType;
    const size = res.resultType.size;
    if ((out === "float" || out === "sdf") && size !== 1) {
      return `The script returns a vec${size}, but the output is a ${out === "sdf" ? "distance (a float)" : "float"}`;
    }
    if ((out === "vec3" || out === "color") && size !== 1 && size !== 3) {
      return `The script returns a vec${size}, but the output is a vec3`;
    }
    return { res, size };
  }

  override readsPoint(ctx: EmitContext): boolean {
    const c = this.checked(ctx);
    if (typeof c === "string") {
      return false;
    }
    const names = referencedNames(c.res.program);
    return Object.keys(BUILTIN_VARS[this.family]).some((k) => names.has(k));
  }

  /** Shader expressions only, until shapes have duals (plan 0008, phase 3). */
  override emitDual(ctx: DualContext): EmitOutputs | undefined {
    if (this.family !== GraphFamily.SHADER) {
      return undefined;
    }
    const c = this.checked(ctx);
    if (typeof c === "string") {
      ctx.error(c);
      return {};
    }
    // Plocal only when read, since it makes the kernels estimate si.J
    const local = referencedNames(c.res.program).has("Plocal") ? ctx.dual.local(ctx.si) : ctx.lift(`${ctx.si}.Plocal`, "vec3");
    const vars = new Map<string, string>([
      ["P", ctx.dual.position(`${ctx.si}.P`)],
      ["Plocal", local],
      ["N", ctx.lift(`${ctx.si}.N`, "vec3")],
      ["V", ctx.lift(`${ctx.si}.V`, "vec3")],
    ]);
    for (const spec of this.inputSpec) {
      vars.set(spec.name, ctx.input(spec.name));
    }
    const result = emitDualProgram(c.res.program, {
      vars,
      prefix: `${ctx.uniqueName("e")}_`,
      line: (stmt) => ctx.line(stmt),
      sdfCall: () => {
        throw new Error("shape calls have no gradient yet");
      },
      dual: ctx.dual,
    });
    return { result: ctx.temp(c.size === 1 && this.outputType !== "float" ? ctx.dual.call("splat", 3, result) : result) };
  }

  /**
   * The result's slope and magnitude bounds, worked out from the script (plan 0009, Phase 2b).
   * A shape result has none: its Distance scale covers it.
   */
  override bounds(ctx: BoundContext): Record<string, Bound> | undefined {
    if (this.outputType === "sdf") {
      return undefined;
    }
    const c = this.checkedScript(String(ctx.read("script") ?? ""));
    if (typeof c === "string") {
      // emit reports it and outputs a constant
      return { result: STEADY };
    }
    const vars = new Map<string, Bound>();
    for (const k in BUILTIN_VARS[this.family]) {
      vars.set(k, this.family === GraphFamily.IMPLICIT ? bound(() => 1) : UNKNOWN);
    }
    for (const spec of this.inputSpec) {
      if (spec.type !== "sdf") {
        vars.set(spec.name, ctx.input(spec.name));
      }
    }
    const b = programBound(c.res.program, { vars });
    if (c.size !== 1 || this.outputType === "float") {
      return { result: b };
    }
    // a float result splats to the vector output
    const r = Math.sqrt(3);
    const { L, M } = b;
    return { result: { varies: b.varies, L: L && (() => r * L()), M: M && (() => r * M()) } };
  }

  override emit(ctx: EmitContext): EmitOutputs {
    const builtins = BUILTIN_VARS[this.family];
    const c = this.checked(ctx);
    if (typeof c === "string") {
      ctx.error(c);
      return {};
    }
    const { res, size } = c;
    const out = this.outputType;

    const vars = new Map<string, string>();
    for (const k in builtins) {
      vars.set(k, builtins[k](ctx));
    }
    for (const spec of this.inputSpec) {
      if (spec.type !== "sdf") {
        vars.set(spec.name, ctx.input(spec.name));
      }
    }

    const hits: string[] = [];
    const result = emitProgram(res.program, {
      vars,
      prefix: `${ctx.uniqueName("e")}_`,
      line: (stmt) => ctx.line(stmt),
      sdfCall: (name, point) => {
        const hit = ctx.sdfAt(name, point);
        hits.push(hit);
        return hit;
      },
    });

    if (out === "sdf") {
      ctx.scalesDistance();
      const l = ctx.temp(`max(${ctx.param("lipschitz")}, 1e-3)`);
      const r = ctx.temp(result);
      const d = ctx.temp(`${r} / ${l}`);
      const near = `${r} / min(${l}, 1.0)`;
      // material and local point come from the shape input nearest the surface
      let nearest = hits[0];
      for (const h of hits.slice(1)) {
        nearest = ctx.temp(`sdf_nearer(${nearest}, ${h})`);
      }
      const hit = nearest !== undefined ? `SdfHit(${d}, ${near}, ${nearest}.mat, ${nearest}.plocal)` : `SdfHit(${d}, ${near}, 0u, ${ctx.p})`;
      return { result: ctx.temp(hit) };
    }
    return { result: ctx.temp(size === 1 && out !== "float" ? `vec3f(${result})` : result) };
  }
}

function scriptProp(value: string): StringProperty {
  return new StringProperty(value)
    .setUIName("Script")
    .setDescription(
      "The expression. Write lets such as `let q = p * 2.0;`, then the result. Inputs are read by name"
    )
    .setMultiline(true);
}

export class ImpExpr extends ExprNodeBase {
  static override family = GraphFamily.IMPLICIT;
  static override listed = true;

  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ImpExpr",
      uiName: "Expression",
      description: "A shape or value written as code. The point is p; a shape input s is evaluated with s(point).",
      props: {
        script: scriptProp("length(p) - 1.0"),
        lipschitz: new FloatProperty(1)
          .setUIName("Distance scale")
          .setDescription(
            "How much faster than 1 the result can change per unit of distance. Raise it if the shape renders with holes or flicker"
          )
          .setRange(0.001, 1000)
          .noUnits(),
      },
    };
  }

  constructor() {
    super();
    this.applySpec([], "sdf");
  }

  /** Its Distance scale covers whatever the script does with its inputs. */
  override takesVarying(): boolean {
    return true;
  }
}
nodegraph.registerNodeType(ImpExpr);

export class ShdExpr extends ExprNodeBase {
  static override family = GraphFamily.SHADER;
  static override listed = true;

  static override graphDef(): nodegraph.NodeDef {
    return {
      typeName: "ShdExpr",
      uiName: "Expression",
      description: "A value written as code. Shading inputs are P, Plocal, N and V.",
      props: { script: scriptProp("N * 0.5 + 0.5") },
    };
  }

  constructor() {
    super();
    this.applySpec([], "color");
  }
}
nodegraph.registerNodeType(ShdExpr);
