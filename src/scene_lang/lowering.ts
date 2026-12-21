import { nodegraph } from "../pathux_core.js";
import { Document } from "../core/document/document.js";
import { GraphFamily } from "../core/document/families.js";
import { familyAllows } from "../graph/base.js";
import { layout } from "../graph/build.js";
import { ImpExpr, ShdExpr, ShdOutput } from "../graph/nodes/index.js";
import { APP_SOCKETS, type SocketOpts } from "../graph/sockets.js";
import { convert, type Report } from "./bind.js";
import type { Range } from "./messages.js";
import { titleOf, type Callable } from "./names.js";
import { writeScript } from "./script.js";
import { GroupCopier } from "./use.js";
import { isDefaultPoint, pointName, type ExprFunction, type FilledSetting, type GroupFunction, type Held, type MaterialValue, type NodeCall, type SettingUse, type StoredGroup, type Value, type WireValue } from "./values.js";

type Node = nodegraph.Node;
type Graph = nodegraph.Graph;
type Socket = nodegraph.NodeSocketBase;

/** Where in the text each node came from, by nodeKey. It outlives the Node objects, since ids are saved. */
export type SourceMap = Map<string, Range>;

interface BuiltGroup {
  ref: string;
  def: nodegraph.GroupDef;
  filled: FilledSetting[];
}

/** Puts materials, groups and shapes into a document as they're needed. */
export class Builder {
  readonly document: Document;
  readonly sourceMap: SourceMap = new Map();
  private readonly materialIds = new Map<MaterialValue, number>();
  private readonly groups = new Map<GroupFunction, BuiltGroup>();
  /** For the groups that come from a file of the app's, by that file's document. */
  private readonly copiers = new Map<Document, GroupCopier>();

  /** `main` is the path of the scene itself, whose groups keep their names when an import has the same ones. */
  constructor(
    readonly report: Report,
    private readonly main: string,
    private readonly mainGroups: ReadonlySet<string>
  ) {
    this.document = new Document();
    this.document.wireGraphs();
  }

  /** Makes the nodes of a shape and links it to the graph's output. */
  shape(shape: WireValue, to: Socket) {
    new Lowering(this, this.document.implicitGraph, GraphFamily.IMPLICIT, "shape").link(shape, to);
  }

  /** The id of a material, added on first use. */
  material(m: MaterialValue): number {
    let id = this.materialIds.get(m);
    if (id === undefined) {
      const material = this.document.addMaterial(m.name);
      id = material.id;
      this.materialIds.set(m, id);
      const { graph } = material;
      for (const n of [...graph.nodes].filter((x) => !(x instanceof ShdOutput))) {
        graph.remove(n);
      }
      const out = graph.nodes[0];
      const key = `material ${id}`;
      this.sourceMap.set(`${key}:${out.id}`, m.range);
      if (m.surface !== undefined) {
        new Lowering(this, graph, GraphFamily.SHADER, key).link(m.surface, out.inputs.surface);
      }
    }
    return id;
  }

  /** Two files can have groups of the same name, but a document can't. */
  private groupRef(name: string, path: string): string {
    const taken = (ref: string) => this.document.groups.find(ref) !== undefined;
    if (!taken(name) && (path === this.main || !this.mainGroups.has(name))) {
      return name;
    }
    const file = path.replace(/^.*[\\/]/, "").replace(/\.\w+$/, "");
    for (let i = 1; ; i++) {
      const ref = `${file}.${name}${i > 1 ? i : ""}`;
      if (!taken(ref)) {
        return ref;
      }
    }
  }

  /** Brings in a group that the app made, with what it needs. */
  private copy(fn: GroupFunction, { path, document, ref }: StoredGroup): { ref: string; def: nodegraph.GroupDef } {
    let copier = this.copiers.get(document);
    if (copier === undefined) {
      copier = new GroupCopier(document, this.document, (inner) => this.groupRef(inner, path));
      this.copiers.set(document, copier);
    }
    const to = this.groupRef(fn.name, fn.range.file.path);
    return copier.copy(ref, to, (key) => this.sourceMap.set(key, fn.range))!;
  }

  /** The definition of a group, made on first use. */
  group(fn: GroupFunction): BuiltGroup {
    const have = this.groups.get(fn);
    if (have !== undefined) {
      return have;
    }
    if (fn.stored !== undefined) {
      const built = { ...this.copy(fn, fn.stored), filled: fn.stored.filled };
      this.groups.set(fn, built);
      return built;
    }
    const ref = this.groupRef(fn.name, fn.range.file.path);
    const def = new nodegraph.GroupDef();
    const filled: FilledSetting[] = [];
    this.document.groups.save(ref, fn.family, def);
    for (const p of fn.params.filter((q) => q.isInput)) {
      def.declareInput(p.key, socket(p.type, "in", { uiName: p.uiName, description: p.description }, p.value));
    }
    const lowering = new Lowering(this, def.subgraph, fn.family, `group ${ref}`, def, filled);
    for (const { key, type, description } of fn.outputs) {
      const inner = def.declareOutput(key, socket(type, "out", { uiName: titleOf(key), description }));
      lowering.link(fn.results.get(key)!, inner);
    }
    // a parameter that only fills settings has no use for its socket
    for (const p of fn.params.filter((q) => q.isInput && q.uses.length > 0)) {
      if (def.inputNode().outputs[p.key].edges.length === 0) {
        def.removeInput(p.key);
      }
    }
    for (const f of filled) {
      nodegraph.exposeEntry(def, { kind: "prop", nodeId: f.nodeId, propKey: f.spec.key, label: f.param.uiName });
    }
    layout(def.subgraph);
    const built = { ref, def, filled };
    this.groups.set(fn, built);
    return built;
  }
}

function socket(type: string, dir: nodegraph.SocketDir, opts: SocketOpts, value?: Value): Socket {
  const cls = APP_SOCKETS[type as keyof typeof APP_SOCKETS] as unknown as new (dir: nodegraph.SocketDir, opts: SocketOpts, value?: unknown) => Socket;
  const held = value?.kind === "num" && type !== "float" ? [value.value, value.value, value.value] : value?.kind === "num" || value?.kind === "vec" ? value.value : undefined;
  return new cls(dir, opts, held);
}

/** Makes the nodes of one graph from the calls that ask for them. */
class Lowering {
  private readonly nodes = new Map<NodeCall, Node>();

  constructor(
    private readonly builder: Builder,
    private readonly graph: Graph,
    private readonly family: GraphFamily,
    /** What nodeKey calls this graph. */
    private readonly key: string,
    private readonly def?: nodegraph.GroupDef,
    private readonly filled: FilledSetting[] = []
  ) {}

  /** Links an output to an input, making the nodes behind it first. */
  link(from: WireValue, to: Socket) {
    const out = this.node(from.call).outputs[from.out] as Socket | undefined;
    // missing on a group that can't be in this graph, which is reported
    if (out !== undefined) {
      this.graph.connect(out, to);
    }
  }

  private node(call: NodeCall): Node {
    let node = this.nodes.get(call);
    if (node === undefined) {
      node = this.make(call);
      this.hold(node, call);
    }
    return node;
  }

  /** Adds the node of a call, without its arguments. */
  private make(call: NodeCall): Node {
    const { fn, range } = call;
    if (fn.kind === "params") {
      const inside = this.def!.inputNode();
      this.nodes.set(call, inside);
      return inside;
    }
    const built = fn.kind === "group" && fn.family === this.family ? this.builder.group(fn) : undefined;
    const node = fn.kind === "node" ? new fn.cls() : fn.kind === "group" ? new nodegraph.GroupNode() : this.family === GraphFamily.IMPLICIT ? new ImpExpr() : new ShdExpr();
    this.nodes.set(call, node);
    this.graph.add(node);
    if (range !== undefined) {
      this.builder.sourceMap.set(`${this.key}:${node.id}`, range);
      if (fn.kind !== "expr" && !familyAllows(fn.family, this.family)) {
        const where = this.family === GraphFamily.IMPLICIT ? "in a material, not in the shape" : "in the shape, not in a material";
        this.builder.report(`${fn.name} only works ${where}`, range);
      }
    }
    if (built !== undefined) {
      this.instance(node as nodegraph.GroupNode, call, built);
    }
    if (fn.kind === "expr") {
      this.script(node as ImpExpr | ShdExpr, fn, range!);
    }
    return node;
  }

  private instance(node: nodegraph.GroupNode, call: NodeCall, { ref, def, filled }: BuiltGroup) {
    node.setDefinition(ref, def);
    node.syncToDefinition();
    for (const { param, fn, spec, nodeId } of filled) {
      const value = call.given?.get(param.key);
      if (value !== undefined) {
        this.store(node.subgraph.nodeIdMap.get(nodeId)!, spec.key, this.setting(fn, spec, value, call.range!));
      }
    }
  }

  /** A parameter's value as one of the settings it fills takes it. It was checked when it was given. */
  private setting(fn: Callable, spec: SettingUse["spec"], value: Value, range: Range): Held {
    return convert(fn, spec, { name: spec.key, value, range, whole: range }, new Set(), () => {})!;
  }

  private script(node: ImpExpr | ShdExpr, fn: ExprFunction, range: Range) {
    const { text, inputs, points, callsShapes } = writeScript(fn.expr);
    for (const name of points) {
      this.checkPoint(name, range);
    }
    if (callsShapes && this.family === GraphFamily.SHADER) {
      this.builder.report("A material can't call a shape", range);
      return;
    }
    // the node saves its spec as it's given, so without the sources
    node.applySpec(inputs.map(({ name, type }) => ({ name, type })), fn.outputs[0].type);
    node.props.script.setValue(text as never);
    for (const { name, source } of inputs) {
      if (typeof source === "object" && "kind" in source) {
        this.link(source, node.inputs[name]);
      } else {
        node.inputs[name].defaultProp.setValue(source as never);
      }
    }
  }

  /** Reports a point that this graph doesn't have. */
  private checkPoint(name: string, range: Range): boolean {
    const ok = (name === "p") === (this.family === GraphFamily.IMPLICIT);
    if (!ok) {
      this.builder.report(`The point names here are ${this.family === GraphFamily.IMPLICIT ? "p" : "P, Plocal, N and V"}`, range);
    }
    return ok;
  }

  private store(node: Node, key: string, held: Held) {
    const value = typeof held === "object" && "kind" in held ? this.builder.material(held as MaterialValue) : held;
    (node.props as Record<string, { setValue(v: unknown): void }>)[key].setValue(value);
  }

  /** Gives a node the arguments of its call. */
  private hold(node: Node, call: NodeCall) {
    for (const [key, held] of call.args) {
      const input = node.inputs[key] as Socket | undefined;
      if (typeof held === "object" && "kind" in held && held.kind === "wire") {
        const point = pointName(held);
        if (point !== undefined && !this.checkPoint(point, call.range!)) {
          continue;
        }
        if (input !== undefined && !(key === "vector" && !input.defaultIsEditable && isDefaultPoint(held))) {
          this.link(held, input);
        }
      } else if (typeof held === "object" && "kind" in held && held.kind === "setting") {
        const { param, fn, spec } = held;
        if (param.value !== undefined) {
          this.store(node, key, this.setting(fn, spec, param.value, call.range!));
        }
        this.filled.push({ ...held, nodeId: node.id });
      } else if (input !== undefined) {
        input.defaultProp.setValue(held as never);
      } else if (call.fn.kind !== "group") {
        this.store(node, key, held);
      }
    }
  }
}
