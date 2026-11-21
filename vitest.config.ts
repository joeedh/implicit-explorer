import { transform } from "esbuild";
import { defineConfig } from "vitest/config";

/**
 * path.ux uses TC39 auto-accessors (`accessor foo`). Vite's oxc transform emits the
 * keyword verbatim and Node can't parse it, so lower those files with esbuild first.
 * Copied from extern/path.ux/vitest.config.ts.
 */
const lowerAutoAccessors = () => ({
  name: "lower-auto-accessors",
  enforce: "pre" as const,
  async transform(code: string, id: string) {
    const path = id.split("?")[0];
    if (id.includes("node_modules") || !/\.(ts|js)$/.test(path)) return null;
    if (!/\baccessor\s/.test(code)) return null;

    const res = await transform(code, {
      target: "es2021",
      loader: path.endsWith(".ts") ? "ts" : "js",
      sourcefile: id,
      sourcemap: true,
    });
    return { code: res.code, map: res.map };
  },
});

export default defineConfig({
  plugins: [lowerAutoAccessors()],
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
  },
});
