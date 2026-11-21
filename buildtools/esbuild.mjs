import esbuild from "esbuild";
import { buildOptions } from "./config.mjs";

const watch = process.argv.includes("--watch");
const minify = process.argv.includes("--minify");

const ctx = await esbuild.context(buildOptions({ minify }));

if (watch) {
  await ctx.watch();
  console.log("watching…");
} else {
  await ctx.rebuild();
  await ctx.dispose();
}
