/**
 * esbuild options for the app bundle. Several of these are load-bearing for path.ux:
 * - keepNames: nstructjs and registerNodeType derive struct/node names from `cls.name`.
 * - treeShaking off: path.ux registers widgets, structs and areas as module side effects.
 * - target es2022: lowers the `accessor` fields path.ux uses.
 */

/** Node builtins and optional deps that path.ux references on non-browser code paths. */
const external = ["fs", "path", "electron", "marked", "parse5", "diff"];

/** @returns {import("esbuild").BuildOptions} */
export function buildOptions({ minify = false } = {}) {
  return {
    entryPoints: [{ in: "src/main.ts", out: "app" }],
    outdir: "dist",
    bundle: true,
    format: "esm",
    target: "es2022",
    platform: "browser",
    sourcemap: "linked",
    jsx: "transform",
    jsxFactory: "jsx",
    jsxFragment: "Fragment",
    treeShaking: false,
    keepNames: true,
    logLevel: "info",
    minify,
    external,
  };
}
