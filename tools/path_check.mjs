#!/usr/bin/env node
/**
 * Checks the path tracer, the reflection model and the denoiser on the GPU, with the app
 * running. The kernels are bundled from source, so what's checked is what the app runs.
 *
 *   node tools/path_check.mjs [--port N | --profile DIR] [--full] [--self-test] [-v] [filter]
 *
 * --full uses more samples and cases. --self-test runs each check on deliberately broken
 * kernels as well, and fails if it passes there. Exits 1 on any failure.
 */
import { close, run } from "./path_check/gpu.mjs";
import { Report, makeChecks } from "./path_check/checks.mjs";

const args = process.argv.slice(2);
const cdpArgs = [];
for (const flag of ["--port", "--profile"]) {
  const i = args.indexOf(flag);
  if (i >= 0) {
    cdpArgs.push(...args.splice(i, 2));
  }
}
const take = (flag) => {
  const i = args.indexOf(flag);
  if (i >= 0) {
    args.splice(i, 1);
  }
  return i >= 0;
};
const full = take("--full");
const selfTest = take("--self-test");
const verbose = take("-v");
const filter = args.join(" ");

try {
  // connects with the options given here; later calls reuse the connection
  await run([], cdpArgs);
  for (const check of makeChecks({ full })) {
    if (!check.name.includes(filter)) {
      continue;
    }
    const t0 = performance.now();
    const rep = new Report(verbose);
    await check.run(rep, {});
    const ok = rep.failures.length === 0;
    console.log(`${ok ? "ok  " : "FAIL"} ${check.name} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
    if (!verbose) {
      rep.failures.forEach((f) => console.log(`     ${f}`));
    }
    let caught = true;
    if (selfTest) {
      for (const [i, patch] of check.broken.entries()) {
        const bad = new Report(false);
        await check.run(bad, patch);
        if (bad.failures.length === 0) {
          caught = false;
          console.log(`FAIL ${check.name}: passes on broken kernel ${i}`);
        } else {
          console.log(`     broken kernel ${i} is caught: ${bad.failures[0]}`);
        }
      }
    }
    if (!ok || !caught) {
      process.exitCode = 1;
    }
  }
} finally {
  close();
}
