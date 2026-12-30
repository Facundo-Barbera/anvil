import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const LINES = {
  "apps/web": 10540,
  "apps/worker": 2430,
  "apps/publisher": 490,
  "packages/protocol": 250,
  "packages/recipes": 980,
  "packages/git": 30,
  "packages/ui": 1150,
  infra: 1220,
};
const BROWSER_KB = 448;

const lines = (folder) =>
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", folder], { encoding: "utf8" })
    .split("\n")
    .filter((file) => /\.(ts|tsx|js|css|sh)$/.test(file) && !file.startsWith("packages/ui/brand/") && existsSync(file))
    .reduce((total, file) => total + readFileSync(file, "utf8").split("\n").length - 1, 0);

const scripts = globSync("apps/web/.next/static/**/*.js");
if (!scripts.length) throw new Error("Build web first");
const browser = scripts.reduce((total, file) => total + gzipSync(readFileSync(file)).length, 0) / 1024;

const sizes = [
  ...Object.entries(LINES).map(([folder, limit]) => ({ part: folder, size: lines(folder), limit, unit: "lines" })),
  { part: "apps/web in the browser", size: Math.ceil(browser), limit: BROWSER_KB, unit: "KB" },
];

console.table(sizes);
const over = sizes.filter(({ size, limit }) => size > limit);
for (const { part, size, limit, unit } of over) console.error(`${part} is over its limit: ${size} of ${limit} ${unit}`);
process.exitCode = over.length ? 1 : 0;
