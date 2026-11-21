#!/usr/bin/env node
/**
 * Launch the app under NW.js with CDP enabled.
 *
 *   node nwjs/launch.mjs [--instance[=NAME] | --ephemeral] [--webgpu=swiftshader] [--scale1] [app args...]
 *
 * - `--scale1` forces device scale factor 1, ignoring Windows display scaling. Only for
 *   pixel-stable screenshots: on a high-DPI screen it makes everything tiny.
 *
 * - Default: this worktree's persistent profile. `--instance=NAME` uses a named
 *   sub-profile; a bare `--instance` or `--ephemeral` uses a throwaway one, deleted on exit.
 * - Prints the profile, PID and CDP port, then stays attached until the app exits.
 *   Drive it with `node tools/cdp.mjs`.
 */
import path from "node:path";
import { launch, APP_DIR } from "./launcher.mjs";
import { deleteProfile, gcThrowawayProfiles, worktreeProfileDir } from "./profile_dir.mjs";

const opts = { appArgs: [] };
let instance;
let throwaway = false;

for (const arg of process.argv.slice(2)) {
  const inst = /^--instance(?:=(.+))?$/.exec(arg);
  if (inst) {
    if (inst[1]) instance = inst[1];
    else throwaway = true;
  } else if (arg === "--ephemeral") throwaway = true;
  else if (arg === "--webgpu=swiftshader") opts.webgpu = "swiftshader";
  else if (arg === "--scale1") opts.scale1 = true;
  else if (arg.startsWith("--remote-")) {
    console.error(`[launch] refusing ${arg}: it exposes CDP to web pages`);
    process.exit(2);
  } else opts.appArgs.push(arg);
}
if (!throwaway) opts.profileDir = worktreeProfileDir(path.resolve(APP_DIR), instance);

const removed = gcThrowawayProfiles();
if (removed.length) console.log(`[launch] removed ${removed.length} leaked throwaway profile(s)`);

const inst = await launch(opts);
console.log(`[launch] profile ${inst.profileDir}${inst.throwaway ? " (throwaway)" : ""}`);
console.log(`[launch] pid ${inst.pid}, CDP port ${inst.port}`);
console.log(`[launch] e.g. node tools/cdp.mjs --port ${inst.port} shot out.png`);

const { code, signal } = await inst.exited;
if (inst.throwaway) deleteProfile(inst.profileDir);
process.exit(signal ? 1 : (code ?? 0));
