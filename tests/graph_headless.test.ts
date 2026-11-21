import { describe, expect, it } from "vitest";
import * as nodegraph from "../extern/path.ux/scripts/graph/index.js";

// Codegen tests import path.ux's headless graph model directly (not the DOM-bound barrel).
describe("path.ux graph model", () => {
  it("loads headless and sorts an empty graph", () => {
    const graph = new nodegraph.Graph();
    const { order, cycles } = graph.sort();
    expect(order.length).toBe(0);
    expect(cycles.length).toBe(0);
  });
});
