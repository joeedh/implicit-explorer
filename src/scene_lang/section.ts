import type { Range } from "./messages.js";
import { nodeFunctions } from "./names.js";
import { combine } from "./special.js";
import { resultOf, type MaterialValue, type WireValue } from "./values.js";

/** A cut through a scene along one axis, to look inside. */
export interface Section {
  /** 0, 1 or 2 for x, y or z. */
  axis: number;
  /** Where on the axis the cut is. */
  at: number;
  /** Which side stays: 1 for the greater values, -1 for the smaller ones. */
  keep: 1 | -1;
}

/** Bright enough to tell the cut from the scene's own surfaces. */
const CUT_COLOR = [0.85, 0.3, 0.12];

/** The part of a shape on one side of a plane, with the cut in a color of its own. */
export function cutOpen(shape: WireValue, { axis, at, keep }: Section): WireValue {
  const range: Range | undefined = shape.call.range;
  const node = (name: string, args: Parameters<typeof resultOf>[0]["args"]) => resultOf({ fn: nodeFunctions().get(name)!, args, range }) as WireValue;
  const material: MaterialValue = {
    kind: "material",
    name: "Section",
    surface: node("principled", new Map<string, number | number[]>([["baseColor", CUT_COLOR], ["roughness", 0.8]])),
    range: range!,
  };
  // a plane is solid below, so it faces the side that goes
  const normal = [0, 1, 2].map((i) => (i === axis ? -keep : 0));
  const plane = node("plane", new Map<string, number | number[]>([["normal", normal], ["offset", -keep * at]]));
  return combine("ImpIntersect", shape, node("paint", new Map<string, WireValue | MaterialValue>([["shape", plane], ["material", material]])), range!);
}
