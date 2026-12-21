#!/usr/bin/env node
/**
 * Dependency-free CDP client for the NW.js app (Node 22+: global fetch and WebSocket).
 *
 *   node tools/cdp.mjs [--port N | --profile DIR] list
 *   node tools/cdp.mjs ... eval "<js expression>"     (awaits promises, prints JSON)
 *   node tools/cdp.mjs ... shot out.png
 *   node tools/cdp.mjs ... logs                       (stream console output until Ctrl+C)
 *
 * The port comes from --port, else the profile's DevToolsActivePort (default: this
 * worktree's persistent profile, as used by nwjs/launch.mjs).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { worktreeProfileDir } from "../nwjs/profile_dir.mjs";

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export function resolvePort(args) {
  const i = args.indexOf("--port");
  if (i >= 0) {
    const port = Number(args[i + 1]);
    args.splice(i, 2);
    return port;
  }
  let profile = worktreeProfileDir(repoRoot);
  const j = args.indexOf("--profile");
  if (j >= 0) {
    profile = args[j + 1];
    args.splice(j, 2);
  }
  const text = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8");
  return Number.parseInt(text.split("\n")[0], 10);
}

export async function pageTarget(port) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find((t) => t.type === "page" && t.url.includes("window.html")) ?? list.find((t) => t.type === "page");
  if (!page) throw new Error(`no page target on port ${port}`);
  return page;
}

export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.onEvent = () => {};
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        this.onEvent(msg);
      }
    });
    ws.addEventListener("close", () => {
      for (const { reject } of this.pending.values()) reject(new Error("the app closed the connection"));
      this.pending.clear();
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error(`cannot connect to ${url}`)), { once: true });
    });
    return new Cdp(ws);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  close() {
    this.ws.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const port = resolvePort(args);
  const [cmd, ...rest] = args;

  if (cmd === "list") {
    console.log(JSON.stringify(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(), null, 2));
    return;
  }

  const cdp = await Cdp.connect((await pageTarget(port)).webSocketDebuggerUrl);
  try {
    if (cmd === "eval") {
      const res = await cdp.send("Runtime.evaluate", {
        expression: rest.join(" "),
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        console.error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
        process.exitCode = 1;
      } else {
        console.log(JSON.stringify(res.result.value, null, 2));
      }
    } else if (cmd === "shot") {
      const out = rest[0] ?? "shot.png";
      const res = await cdp.send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(out, Buffer.from(res.data, "base64"));
      console.log(`wrote ${out}`);
    } else if (cmd === "logs") {
      cdp.onEvent = (msg) => {
        if (msg.method === "Runtime.consoleAPICalled") {
          const text = msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(" ");
          console.log(`[${msg.params.type}] ${text}`);
        } else if (msg.method === "Runtime.exceptionThrown") {
          console.log(`[exception] ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
        }
      };
      await cdp.send("Runtime.enable");
      await new Promise(() => {});
    } else {
      console.error("usage: cdp.mjs [--port N | --profile DIR] list | eval <expr> | shot [out.png] | logs");
      process.exitCode = 2;
    }
  } finally {
    if (cmd !== "logs") cdp.close();
  }
}

/** Connects to the app page; resolves the port like the CLI (args may carry --port/--profile). */
export async function connectApp(args = []) {
  const port = resolvePort(args);
  return Cdp.connect((await pageTarget(port)).webSocketDebuggerUrl);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
