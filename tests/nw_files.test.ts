import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeFileSafely } from "../src/core/file/nw_files.js";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "impx-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const bytes = (s: string) => new TextEncoder().encode(s);
const refuse = (code: string) => () => {
  throw Object.assign(new Error(code), { code });
};

describe("saving over a file", () => {
  it("replaces it, and leaves nothing else behind", () => {
    const f = path.join(dir, "a.implicit");
    writeFileSafely(f, bytes("one"), fs);
    writeFileSafely(f, bytes("two"), fs);
    expect(fs.readFileSync(f, "utf8")).toBe("two");
    expect(fs.readdirSync(dir)).toEqual(["a.implicit"]);
  });

  it("writes directly when it can't be renamed over", () => {
    const f = path.join(dir, "a.implicit");
    fs.writeFileSync(f, "old");
    for (const code of ["EPERM", "EACCES", "EBUSY"]) {
      writeFileSafely(f, bytes(code), { ...fs, renameSync: refuse(code) });
      expect(fs.readFileSync(f, "utf8")).toBe(code);
      expect(fs.readdirSync(dir)).toEqual(["a.implicit"]);
    }
  });

  it("keeps the old file when the disk is full", () => {
    const f = path.join(dir, "a.implicit");
    fs.writeFileSync(f, "old");
    expect(() => writeFileSafely(f, bytes("new"), { ...fs, writeFileSync: refuse("ENOSPC") })).toThrow("ENOSPC");
    expect(fs.readFileSync(f, "utf8")).toBe("old");
    expect(fs.readdirSync(dir)).toEqual(["a.implicit"]);
  });

  it("writes what a link points to", () => {
    const real = path.join(dir, "real.implicit");
    const link = path.join(dir, "link.implicit");
    fs.writeFileSync(real, "old");
    try {
      fs.symlinkSync(real, link);
    } catch {
      return; // Windows may not allow links
    }
    writeFileSafely(link, bytes("new"), fs);
    expect(fs.readFileSync(real, "utf8")).toBe("new");
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
  });
});
