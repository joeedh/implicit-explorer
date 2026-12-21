import { nameProblem } from "../graph/expr/index.js";
import type { WireType } from "../graph/sockets.js";
import { POINT_NAMES, pointName, type FieldExpr, type NumValue, type Vec, type VecValue, type WireValue } from "./values.js";

/** An input of an Expression node, with what it holds or links. */
export interface ScriptInput {
  name: string;
  type: WireType;
  source: number | Vec | WireValue;
}

export interface Script {
  text: string;
  inputs: ScriptInput[];
  /** The points it reads, by name. */
  points: Set<string>;
  callsShapes: boolean;
}

// How tightly each operator binds, as in the script parser. Everything else is an ATOM.
const POWER: Record<string, number> = {
  "||": 1, "&&": 2, "==": 3, "!=": 3, "<": 4, "<=": 4, ">": 4, ">=": 4, "+": 5, "-": 5, "*": 6, "/": 6, "%": 6,
};
const UNARY = 7;
const ATOM = 8;

class Writer {
  private readonly lines: string[] = [];
  private readonly taken = new Set(POINT_NAMES);
  /** The names of the lets and constants written so far. A constant is known by its object. */
  private readonly names = new Map<object, string>();
  readonly inputs: ScriptInput[] = [];
  readonly points = new Set<string>();
  callsShapes = false;

  script(e: FieldExpr): Script {
    const result = this.write(e, 0);
    const { inputs, points, callsShapes } = this;
    return { text: [...this.lines, result].join("\n"), inputs, points, callsShapes };
  }

  /** A free name close to the one that's wanted. */
  private unique(wanted: string): string {
    for (let i = 1; ; i++) {
      const name = i === 1 ? wanted : `${wanted}${/\d$/.test(wanted) ? "_" : ""}${i}`;
      if (nameProblem(name, this.taken) === undefined) {
        this.taken.add(name);
        return name;
      }
    }
  }

  private input(wanted: string, type: WireType, source: ScriptInput["source"]): string {
    const name = this.unique(wanted);
    this.inputs.push({ name, type, source });
    return name;
  }

  private wire(w: WireValue): string {
    const point = pointName(w);
    if (point !== undefined) {
      this.points.add(point);
      return point;
    }
    const same = this.inputs.find((i) => typeof i.source === "object" && "kind" in i.source && i.source.call === w.call && i.source.out === w.out);
    const single = w.call.fn.outputs.length === 1 && w.call.fn.kind !== "params";
    return same?.name ?? this.input(w.name ?? (single ? w.call.fn.name : w.out), w.type, w);
  }

  private constant(c: NumValue | VecValue): string {
    let text = this.names.get(c);
    if (text === undefined) {
      const wanted = c.name === "" ? "k" : c.name!;
      if (c.kind === "num" || c.value.length === 3) {
        text = this.input(wanted, c.kind === "num" ? "float" : "vec3", c.value);
      } else {
        // there are no sockets for two or four numbers
        const parts = c.value.map((v, i) => this.input(`${wanted}${"XYZW"[i]}`, "float", v));
        text = `vec${parts.length}(${parts.join(", ")})`;
      }
      this.names.set(c, text);
    }
    return text;
  }

  /** The text of e, in parentheses when it binds less tightly than its place needs. */
  private write(e: FieldExpr, needs: number): string {
    const [text, power] = this.parts(e);
    return power < needs ? `(${text})` : text;
  }

  private parts(e: FieldExpr): [string, number] {
    switch (e.kind) {
      case "const": {
        const c = e.value;
        if (c.kind === "bool") {
          return [String(c.value), ATOM];
        }
        if (c.name !== undefined) {
          return [this.constant(c), ATOM];
        }
        return c.kind === "num" ? [String(c.value), c.value < 0 ? UNARY : ATOM] : [`vec${c.value.length}(${c.value.join(", ")})`, ATOM];
      }
      case "wire":
        return [this.wire(e.wire), ATOM];
      case "let": {
        let name = this.names.get(e);
        if (name === undefined) {
          const value = this.write(e.value, 0);
          name = this.unique(e.name);
          this.lines.push(`let ${name} = ${value};`);
          this.names.set(e, name);
        }
        return [name, ATOM];
      }
      case "unary":
        return [`${e.op}${this.write(e.arg, UNARY)}`, UNARY];
      case "binary": {
        const power = POWER[e.op];
        const left = this.write(e.left, power);
        return [`${left} ${e.op} ${this.write(e.right, power + 1)}`, power];
      }
      case "call":
        return [`${e.callee}(${e.args.map((a) => this.write(a, 0)).join(", ")})`, ATOM];
      case "shape":
        this.callsShapes = true;
        return [`${this.wire({ ...e.shape, name: e.shape.name ?? "shape" })}(${this.write(e.point, 0)})`, ATOM];
      case "swizzle":
        return [`${this.write(e.base, ATOM)}.${e.comps}`, ATOM];
    }
  }
}

/** Writes the script of an Expression node, and lists the inputs it needs. */
export function writeScript(e: FieldExpr): Script {
  return new Writer().script(e);
}
