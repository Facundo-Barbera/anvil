// What AWS runs, and next to it the .wasm that the engine of the recipes looks for beside its code.
import { copyFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { build } from "esbuild";

rmSync("dist", { recursive: true, force: true });
await build({
  entryPoints: ["src/index.ts", "src/flows.ts", "src/database.ts"],
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  // What is loaded later stays in files of its own, so that a new server starts without it.
  splitting: true,
  // The libraries of AWS have both kinds of modules, and only these keep their names when they are loaded later. Some say
  // so here, and others with the condition "module".
  mainFields: ["module", "main"],
  minify: true,
  keepNames: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // What is only for a server says so with the first one, and refuses to load without it.
  conditions: ["react-server", "module"],
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
const engine = createRequire(import.meta.url).resolve("@jitl/quickjs-wasmfile-release-sync");
copyFileSync(path.join(path.dirname(engine), "emscripten-module.wasm"), "dist/emscripten-module.wasm");
