import { describe, expect, it } from "vitest";
import { checkVersion, FILE_VERSION, parseVersion, versionToInt } from "../src/core/version.js";

describe("file version", () => {
  it("accepts the current version", () => {
    expect(() => checkVersion(FILE_VERSION)).not.toThrow();
  });

  it("rejects minor/micro of 64 or more, which would collide in nstructjs's base-64 packing", () => {
    expect(() => checkVersion({ major: 0, minor: 64, micro: 0 })).toThrow(/below 64/);
    expect(() => checkVersion({ major: 0, minor: 0, micro: 64 })).toThrow(/below 64/);
  });

  it("rejects prerelease tags and junk", () => {
    expect(() => parseVersion("0.1.0-dev")).toThrow();
    expect(() => parseVersion("1.2")).toThrow();
    expect(parseVersion("1.2.3")).toEqual({ major: 1, minor: 2, micro: 3 });
  });

  it("orders versions the way nstructjs does", () => {
    expect(versionToInt({ major: 0, minor: 1, micro: 63 })).toBeLessThan(versionToInt({ major: 0, minor: 2, micro: 0 }));
  });
});
