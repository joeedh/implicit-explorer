/** The part of scene.mjs that talks to the running app: SceneTool in src/core/scene_tool.ts. */
import { connectApp } from "./cdp.mjs";

/** Something to tell the user, without a stack trace. */
export class ToolError extends Error {}

/** Connects to the app. `args` may hold --port or --profile. */
export async function connectScene(args) {
  let cdp;
  try {
    cdp = await connectApp(args);
  } catch {
    throw new ToolError("The app isn't running. Start it with pnpm launch, or give the --port of another instance");
  }
  const app = new SceneApp(cdp);
  if ((await app.evaluate("typeof globalThis._debug?.scene?.sheet")) !== "function") {
    cdp.close();
    throw new ToolError("That app is older than the code on disk. Build it and start it again");
  }
  return app;
}

class SceneApp {
  constructor(cdp) {
    this.cdp = cdp;
  }

  async evaluate(expression) {
    const sent = this.cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    const r = await sent.catch((e) => {
      throw new ToolError(`Lost the app: ${e.message}`);
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    }
    return r.result.value;
  }

  /** Calls a method of SceneTool. */
  call(method, ...args) {
    return this.evaluate(`_debug.scene.${method}(${args.map((a) => JSON.stringify(a)).join(", ")})`);
  }

  /** Waits until the app draws the code with this hash. Returns its messages, and whether it does. */
  async drawing(hash, timeoutMs) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const s = await this.call("status", hash);
      if (s.drawing || s.messages.some((m) => !m.warning) || Date.now() > until) {
        return s;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  close() {
    this.cdp.close();
  }
}
