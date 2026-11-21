import { describe, expect, it } from "vitest";
import { checkScript, emitProgram, F32, VEC3, type ExprType } from "../src/graph/expr/index.js";

const SHAPE: ExprType = { kind: "sdf" };
const VARS = new Map<string, ExprType>([
  ["p", VEC3],
  ["r", F32],
  ["s", SHAPE],
]);

function compile(src: string) {
  const res = checkScript(src, VARS);
  const lines: string[] = [];
  const calls: string[] = [];
  let result: string | undefined;
  if (res.resultType !== undefined) {
    result = emitProgram(res.program, {
      vars: new Map([
        ["p", "p"],
        ["r", "in_r"],
        ["s", "s"],
      ]),
      prefix: "e0_",
      line: (l) => lines.push(l),
      sdfCall: (name, point) => {
        calls.push(`${name}@${point}`);
        const v = `h${calls.length}`;
        lines.push(`let ${v} = sdf_${name}(${point});`);
        return v;
      },
    });
  }
  return { ...res, lines, calls, result };
}

function firstError(src: string) {
  const { errors } = compile(src);
  expect(errors.length).toBeGreaterThan(0);
  const e = errors[0];
  return { message: e.message, text: src.slice(e.range.start, e.range.end) };
}

describe("expression language", () => {
  it("emits lets and a result, with literals kept out of WGSL const evaluation", () => {
    const c = compile("let q = p * 2.0;\nlength(q) - r");
    expect(c.errors).toEqual([]);
    expect(c.resultType).toEqual(F32);
    expect(c.lines).toEqual(["let e0_q = (p * xm_rt(2.0));"]);
    expect(c.result).toBe("(length(e0_q) - in_r)");
  });

  it("respects precedence and unary minus", () => {
    const c = compile("-r * 2.0 + 1.0 < 3.0 && true");
    expect(c.result).toBe("(((((-in_r) * xm_rt(2.0)) + xm_rt(1.0)) < xm_rt(3.0)) && true)");
  });

  it("splats scalars for built-ins and comparisons", () => {
    expect(compile("max(p, 0.0)").result).toBe("max(p, vec3f(xm_rt(0.0)))");
    expect(compile("any(p < 1.0)").result).toBe("any((p < vec3f(xm_rt(1.0))))");
    expect(compile("p % 2.0").result).toBe("xm_mod3(p, vec3f(xm_rt(2.0)))");
  });

  it("guards built-ins that fail on bad arguments", () => {
    expect(compile("sqrt(r)").result).toBe("sqrt(max(in_r, 0.0))");
    expect(compile("pow(r, 2.0)").result).toBe("pow(abs(in_r), xm_rt(2.0))");
    expect(compile("normalize(p).x").result).toBe("xm_normalize3(p).x");
    expect(compile("asin(p)").result).toBe("asin(clamp(p, vec3f(-1.0), vec3f(1.0)))");
  });

  it("calls shape inputs at a point and hoists the call", () => {
    const c = compile("let q = p + vec3(0.0, 1.0, 0.0);\nmin(s(q), s(p)) - 0.1");
    expect(c.errors).toEqual([]);
    expect(c.calls).toEqual(["s@e0_q", "s@p"]);
    expect(c.result).toBe("(min(h1.d, h2.d) - xm_rt(0.1))");
  });

  it("builds vectors from mixed parts and swizzles", () => {
    const c = compile("vec4(p.xy, r, 1.0).bgr");
    expect(c.resultType).toEqual(VEC3);
    expect(c.result).toBe("vec4f(p.xy, in_r, xm_rt(1.0)).bgr");
  });

  it("reports errors with the range of the code at fault", () => {
    expect(firstError("foo + 1.0")).toEqual({ message: 'Unknown name "foo"', text: "foo" });
    expect(firstError("p.xg").text).toBe("p.xg");
    expect(firstError("p.w").message).toMatch(/no component/);
    expect(firstError("r.x").message).toMatch(/components of a float/);
    expect(firstError("p < r && true").message).toMatch(/any\(\), all\(\)/);
    expect(firstError("s + 1.0")).toMatchObject({ text: "s" });
    expect(firstError("s(r)").text).toBe("r");
    expect(firstError("vec3(p, r)").message).toMatch(/needs 3 components/);
    expect(firstError("let sin = 1.0; sin").text).toBe("sin");
    expect(firstError("let r = 1.0; r").message).toMatch(/already defined/);
    expect(firstError("1e40").message).toMatch(/too large/);
    expect(firstError("r +").message).toMatch(/end of script/);
    expect(firstError("r; let x = 1.0; x").message).toMatch(/let must come before/);
    expect(firstError("r # 2").message).toMatch(/Unexpected character/);
    expect(firstError("clamp(p, 0.0)").message).toMatch(/Usage: clamp/);
  });

  it("ignores comments", () => {
    expect(compile("// radius\nr // trailing").result).toBe("in_r");
  });
});
