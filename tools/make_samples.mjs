#!/usr/bin/env node
/**
 * Writes samples/*.implicit from the builders in src/samples/scenes.ts.
 *
 *   node tools/make_samples.mjs [--check]
 *
 * --check writes nothing, and fails if a file differs from what its builder makes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { buildOptions } from "../buildtools/config.mjs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const check = process.argv.includes("--check");

const ENTRY = `
export { buildSamples } from "./src/samples/scenes.ts";
export { writeFile } from "./src/core/file/file_format.ts";
`;

const { entryPoints: _e, outdir: _o, ...options } = buildOptions();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "impx-samples-"));
try {
  const bundle = path.join(tmp, "samples.mjs");
  await esbuild.build({
    ...options,
    stdin: { contents: ENTRY, resolveDir: repoRoot, loader: "ts" },
    outfile: bundle,
    platform: "node",
    sourcemap: false,
    logLevel: "error",
  });
  const { buildSamples, writeFile } = await import(pathToFileURL(bundle).href);

  const dir = path.join(repoRoot, "samples");
  fs.mkdirSync(dir, { recursive: true });
  let changed = 0;
  for (const { name, document } of await buildSamples()) {
    const file = path.join(dir, `${name}.implicit`);
    const data = Buffer.from(writeFile({ document }));
    const same = fs.existsSync(file) && fs.readFileSync(file).equals(data);
    changed += same ? 0 : 1;
    console.log(`${same ? "same   " : check ? "DIFFERS" : "wrote  "} ${name}.implicit, ${data.length} bytes`);
    if (!same && !check) {
      fs.writeFileSync(file, data);
    }
  }
  process.exitCode = check && changed > 0 ? 1 : 0;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
