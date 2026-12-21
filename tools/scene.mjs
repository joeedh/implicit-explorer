#!/usr/bin/env node
/**
 * Compiles scenes written in the scene language (docs/scene-language.md), and draws them in the running app.
 *
 *   node tools/scene.mjs check file.scene ...           prints messages and the scene's size
 *   node tools/scene.mjs save file.scene out.implicit   writes a file for the app
 *   node tools/scene.mjs functions [name]               lists the functions, or describes one
 *
 * These need the app:
 *
 *   node tools/scene.mjs shot file.scene [options]      draws it into an image, without changing what's open
 *   node tools/scene.mjs run file.scene [--force]       opens it in the app
 *   node tools/scene.mjs probe file.scene x,y,z ...     the distance and material at points
 *
 * Options of shot, with one picture for each combination of only, sweep, views and debug:
 *
 *   --out image.png             where it goes; the default is a file in the system's temp folder
 *   --views front,top,30/20     home, front, back, left, right, top, bottom, or yaw/pitch
 *   --debug normals,steps       the renderer's debug views; none is the normal picture
 *   --only name                 draws one shape of the scene, or an expression: "mushroom(height: 2)"
 *   --section x=0               cuts the scene open; x<0 or x>0 says which side stays
 *   --sweep name=1,2,3          one picture for each value of a let
 *   --zoom 2, --target x,y,z    closer, and looking at another point than the scene's home view
 *   --path, --samples 64        path traced, and how many samples per pixel
 *   --size 640x480              of each picture
 *
 * shot, run, probe, check and save all take --set name=value, which gives a let of the scene another value.
 * The app is this folder's, unless --port or --profile names another. Exits with 1 when something failed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { buildOptions } from "../buildtools/config.mjs";
import { connectScene, ToolError } from "./scene_app.mjs";
import { assignment, cameras, number, parseArgs, point, section } from "./scene_args.mjs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const ENTRY = `
export * from "./src/scene_lang/index.ts";
export { readFile, writeFile } from "./src/core/file/file_format.ts";
export { RenderMode, RenderResolution } from "./src/core/document/render_enums.ts";
`;

const MAX_PICTURES = 24;
/** The longest side of a canvas that the GPU takes, and room for a label over each picture. */
const MAX_SIDE = 16384;
const LABEL_ROOM = 22;
const PATH_SAMPLES = 64;

/** The compiler, bundled from source, so it's always the current one. */
async function loadCompiler() {
  const { entryPoints: _e, outdir: _o, ...options } = buildOptions();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "impx-scene-"));
  try {
    const bundle = path.join(tmp, "scene.mjs");
    await esbuild.build({
      ...options,
      absWorkingDir: repoRoot,
      stdin: { contents: ENTRY, resolveDir: repoRoot, loader: "ts" },
      outfile: bundle,
      platform: "node",
      sourcemap: false,
      logLevel: "error",
    });
    return await import(pathToFileURL(bundle).href);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** The path of a file that a scene names, from the folder of the scene. */
function resolve(spec, from) {
  return path.isAbsolute(spec) ? path.normalize(spec) : path.join(path.dirname(from.path), spec);
}

/** Reads an imported scene. */
function load(spec, from) {
  const file = resolve(spec, from);
  try {
    return { path: file, source: fs.readFileSync(file, "utf8") };
  } catch {
    return undefined;
  }
}

/** Reads a file that the app saved, once. */
function documentLoader(lang) {
  const files = new Map();
  return (spec, from) => {
    const file = resolve(spec, from);
    if (!files.has(file)) {
      // it says so for every class of the user interface, whose layout is in the file too
      const { log, warn } = console;
      console.log = console.warn = () => {};
      try {
        files.set(file, { path: file, document: lang.readFile(fs.readFileSync(file)).document });
      } catch {
        files.set(file, undefined);
      } finally {
        Object.assign(console, { log, warn });
      }
    }
    return files.get(file);
  };
}

/** Writes a file, and its folder if that's missing. */
function writeOut(file, data, options) {
  try {
    fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    fs.writeFileSync(file, data, options);
  } catch (e) {
    if (e.code === "EEXIST" && options?.flag === "wx") {
      return false;
    }
    throw new ToolError(`Can't write ${file}: ${fs.statSync(file, { throwIfNoEntry: false })?.isDirectory() ? "it's a folder" : e.message}`);
  }
  return true;
}

/** Compiles scenes, and prints each message once. */
class Compiler {
  constructor(lang, set) {
    this.lang = lang;
    this.set = new Map((set ?? []).map((s) => assignment(s, "set")));
    this.loadDocument = documentLoader(lang);
    this.printed = new Set();
  }

  say(messages, file) {
    for (const m of messages) {
      const text = this.lang.formatMessage(m, file);
      if (!this.printed.has(text)) {
        this.printed.add(text);
        console.log(text);
      }
    }
  }

  /** Checks a file and prints the outcome; undefined when it has errors. */
  check(file, options = {}, quiet = false) {
    let source;
    try {
      source = fs.readFileSync(file, "utf8");
    } catch {
      throw new ToolError(`Can't read ${file}`);
    }
    const { set, ...rest } = options;
    const scene = this.lang.checkScene(source, { path: path.normalize(file), load, loadDocument: this.loadDocument, set: new Map([...this.set, ...(set ?? [])]), ...rest });
    this.say(scene.messages, file);
    if (this.lang.hasErrors(scene.messages)) {
      const n = scene.messages.filter((m) => !m.warning).length;
      const values = (set ?? []).map(([name, value]) => ` with ${name} = ${value}`).join("");
      console.log(`${file}${values}: ${n} error${n > 1 ? "s" : ""}`);
      return undefined;
    }
    if (!quiet) {
      console.log(`${file}: ok, ${this.lang.sceneSummary(scene)}`);
    }
    return scene;
  }

  bytes(scene) {
    return Buffer.from(this.lang.writeFile({ document: scene.document })).toString("base64");
  }

  /** Prints what the app found wrong with a scene, at its place in the text. */
  fromApp(scene, messages, file) {
    this.say(messages.map(({ key, message, warning }) => ({ message, warning, range: scene.sourceMap.get(key), trace: [] })), file);
  }
}

const appArgs = ({ port, profile }) => [...(port !== undefined ? ["--port", port] : []), ...(profile !== undefined ? ["--profile", profile] : [])];

/** Every picture that shot is asked for: the scenes, and the cells of each. */
function pictures(compiler, file, options) {
  const { lang } = compiler;
  const whole = compiler.check(file, {}, true);
  if (whole === undefined) {
    return undefined;
  }
  const views = cameras(whole.document.renderSettings, options);
  const names = lang.debugViews();
  const debug = (options.debug ?? "").split(",").map((d) => d.trim());
  const wrong = debug.find((d) => d !== "" && !Object.hasOwn(names, d));
  if (wrong !== undefined) {
    throw new ToolError(`There's no debug view "${wrong}". There's ${Object.keys(names).join(", ")}`);
  }

  const [swept, list] = options.sweep !== undefined ? assignment(options.sweep, "sweep") : [];
  const values = swept !== undefined ? lang.listItems(list) : [undefined];
  if (values === undefined || values.length === 0) {
    throw new ToolError(`--sweep is written as name=1,2,3, not "${options.sweep}"`);
  }
  const shapes = options.only ?? [undefined];
  const count = values.length * shapes.length * views.length * debug.length;
  if (count > MAX_PICTURES) {
    throw new ToolError(`That's ${count} pictures; the most in one image is ${MAX_PICTURES}`);
  }

  const out = [];
  let ok = true;
  for (const only of shapes) {
    for (const value of values) {
      const make = { only, set: value !== undefined ? [[swept, value]] : [] };
      let scene = only === undefined && value === undefined ? whole : compiler.check(file, make, true);
      if (scene !== undefined && options.section !== undefined) {
        const [camera] = cameras(scene.document.renderSettings, options);
        scene = compiler.check(file, { ...make, section: section(options.section, camera) }, true);
      }
      if (scene === undefined) {
        ok = false;
        continue;
      }
      const s = scene.document.renderSettings;
      s.mode = options.path ? lang.RenderMode.PATH_TRACE : lang.RenderMode.PREVIEW;
      s.resolution = lang.RenderResolution.FULL;
      const samples = options.samples !== undefined ? Math.round(number(options.samples, "--samples", 1)) : undefined;
      s.previewSamples = samples ?? s.previewSamples;
      s.targetSamples = samples ?? Math.min(s.targetSamples, PATH_SAMPLES);
      // a sweep can change the home view
      const cells = cameras(s, options).flatMap(({ label, ...camera }) =>
        debug.map((d) => {
          const parts = [only, value !== undefined ? `${swept} = ${value}` : undefined, views.length > 1 || count === 1 ? label : undefined, debug.length > 1 ? d || "none" : undefined];
          return { ...camera, label: parts.filter((x) => x !== undefined).join(", "), debugView: d === "" ? s.debugView : names[d] };
        })
      );
      out.push({ scene, cells });
    }
  }
  return ok ? out : undefined;
}

async function shot(compiler, file, options) {
  const all = pictures(compiler, file, options);
  if (all === undefined) {
    return false;
  }
  const count = all.reduce((n, a) => n + a.cells.length, 0);
  const size = /^(\d+)x(\d+)$/.exec(options.size ?? (count > 1 ? "640x480" : "960x720"));
  const [width, height] = (size ?? []).slice(1).map(Number);
  if (size === null || width < 16 || height < 16 || width > 4096 || height > 4096) {
    throw new ToolError(`--size is written as 640x480, from 16 to 4096 each, not "${options.size}"`);
  }
  const perScene = all[0].cells.length;
  const columns = all.length > 1 && perScene > 1 && perScene <= 4 ? perScene : count <= 3 ? count : Math.ceil(Math.sqrt(count));
  const sheet = [width * columns, (height + LABEL_ROOM) * Math.ceil(count / columns)];
  if (Math.max(...sheet) > MAX_SIDE) {
    throw new ToolError(`${count} pictures of that size make an image of ${sheet.join("x")}; the most is ${MAX_SIDE} each way. Use a smaller --size`);
  }
  const out = path.resolve(options.out ?? path.join(os.tmpdir(), "implicit-shots", `${path.basename(file, ".scene")}.png`));
  if (fs.statSync(out, { throwIfNoEntry: false })?.isDirectory()) {
    throw new ToolError(`--out should name an image, and ${out} is a folder`);
  }

  const app = await connectScene(appArgs(options));
  const stop = () => void app.call("cancel").finally(() => process.exit(130));
  process.once("SIGINT", stop);
  try {
    const t0 = Date.now();
    const scenes = all.map(({ scene, cells }) => ({ data: compiler.bytes(scene), hash: scene.compiled.hash, cells }));
    const r = await app.call("sheet", { scenes, width, height, columns, timeoutMs: options.path ? 600_000 : 120_000 });
    if (r.png === undefined) {
      const { scene } = all[r.scene];
      compiler.fromApp(scene, r.messages, file);
      if (r.messages.length === 0) {
        throw new ToolError(r.error);
      }
      return false;
    }
    writeOut(out, Buffer.from(r.png, "base64"));
    console.log(`wrote ${out} (${count > 1 ? `${count} pictures, ` : ""}${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    return true;
  } finally {
    process.off("SIGINT", stop);
    app.close();
  }
}

/** Keeps the open document in a file next to the scene, under a name that isn't in use. */
function keep(file, data) {
  for (let i = 1; ; i++) {
    const to = file.replace(/(?:\.scene)?$/, `.replaced${i > 1 ? i : ""}.implicit`);
    if (writeOut(to, Buffer.from(data, "base64"), { flag: "wx" })) {
      return to;
    }
  }
}

async function run(compiler, file, options) {
  const scene = compiler.check(file);
  if (scene === undefined) {
    return false;
  }
  const app = await connectScene(appArgs(options));
  try {
    const request = { data: compiler.bytes(scene), name: path.basename(file, ".scene"), key: path.resolve(file), named: scene.settings };
    let r = await app.call("show", { ...request, force: false });
    if (!r.shown && r.unsaved && options.force) {
      console.log(`kept the open document as ${keep(file, await app.call("backup"))}`);
      r = await app.call("show", { ...request, force: true });
    }
    if (!r.shown) {
      throw new ToolError(`${r.reason}${r.unsaved ? ". Save them there, or use --force, which keeps a copy next to the scene" : ""}`);
    }
    if (r.kept.length > 0) {
      console.log(`settings as changed in the app, not as in the text: ${r.kept.join(", ")}`);
    }
    if (r.overruled.length > 0) {
      console.log(`settings changed in the app, now as in the text again: ${r.overruled.join(", ")}`);
    }
    if (r.hash !== scene.compiled.hash) {
      console.log("warning: the app is older than the code on disk. Build it and start it again");
    }
    const { drawing, messages } = await app.drawing(r.hash, 15_000);
    compiler.fromApp(scene, messages.filter((m) => !scene.messages.some((s) => s.message === m.message)), file);
    if (!drawing) {
      console.log(messages.some((m) => !m.warning) ? "the app can't draw it" : "it's open in the app, but not drawn yet. Is the window hidden?");
    }
    return !messages.some((m) => !m.warning);
  } finally {
    app.close();
  }
}

async function probe(compiler, file, points, options) {
  const at = points.map((p) => point(p, "A point"));
  const scene = compiler.check(file, {}, true);
  if (scene === undefined) {
    return false;
  }
  const app = await connectScene(appArgs(options));
  try {
    const r = await app.call("probe", compiler.bytes(scene), at);
    if (r.points === undefined) {
      compiler.fromApp(scene, r.messages, file);
      if (r.messages.length === 0) {
        throw new ToolError(r.error);
      }
      return false;
    }
    const { materials } = scene.document;
    for (const [i, { distance, material }] of r.points.entries()) {
      const name = (materials.find((m) => m.id === material) ?? materials[0]).name;
      console.log(`${points[i]}: ${distance.toFixed(4)} (${distance < 0 ? "inside" : "outside"}), ${name}`);
    }
    return true;
  } finally {
    app.close();
  }
}

const SHOT = ["set", "out", "views", "debug", "only", "section", "sweep", "zoom", "target", "path", "samples", "size", "port", "profile"];

/** Each command: its options, how many arguments it takes, and what it does. */
const COMMANDS = {
  check: { options: ["set"], min: 1, run: (c, files) => files.map((f) => c.check(f)).every((s) => s !== undefined) },
  save: {
    options: ["set"],
    min: 2,
    max: 2,
    run(c, [file, out]) {
      if (path.extname(out) !== ".implicit") {
        throw new ToolError(`${out} should end in .implicit`);
      }
      const scene = c.check(file);
      if (scene !== undefined) {
        writeOut(out, Buffer.from(c.bytes(scene), "base64"));
        console.log(`wrote ${out}`);
      }
      return scene !== undefined;
    },
  },
  functions: {
    options: [],
    min: 0,
    max: 1,
    run(c, [name]) {
      const text = name !== undefined ? c.lang.describeFunction(name) : c.lang.functionList();
      console.log(text ?? `There's no function "${name}"`);
      return text !== undefined;
    },
  },
  shot: { options: SHOT, min: 1, max: 1, run: (c, [file], options) => shot(c, file, options) },
  run: { options: ["set", "force", "port", "profile"], min: 1, max: 1, run: (c, [file], options) => run(c, file, options) },
  probe: { options: ["set", "port", "profile"], min: 2, run: (c, [file, ...points], options) => probe(c, file, points, options) },
};

const [name, ...args] = process.argv.slice(2);
const command = Object.hasOwn(COMMANDS, name ?? "") ? COMMANDS[name] : undefined;
try {
  const { plain, options } = command !== undefined ? parseArgs(args, command.options) : { plain: [] };
  if (command === undefined || plain.length < command.min || plain.length > (command.max ?? Infinity)) {
    // the comment at the top of this file is the help
    const help = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
    console.error(/\/\*\*\n([\s\S]*?)\n \*\//.exec(help)[1].replace(/^ \* ?/gm, ""));
    process.exitCode = 2;
  } else {
    const compiler = new Compiler(await loadCompiler(), options.set);
    process.exitCode = (await command.run(compiler, plain, options)) ? 0 : 1;
  }
} catch (e) {
  if (!(e instanceof ToolError)) {
    throw e;
  }
  console.error(e.message);
  process.exitCode = 1;
}
