import { spawn } from "node:child_process";
import { serveTurboCache } from "./index.js";

// CI: runs a command whose turbo uses the shared cache. Without the cache the command runs all the same.
const [access, command, ...args] = process.argv.slice(2);
if (!command || (access !== "read" && access !== "write")) throw new Error("Usage: run.js read|write command");

const cache: Record<string, string> = await serveTurboCache({
  repository: process.env.GITHUB_REPOSITORY!,
  readFrom: ["ci"],
  writeAs: access === "write" ? "ci" : null,
}).then(
  (url) => ({ TURBO_API: url, TURBO_TEAM: "anvil", TURBO_TOKEN: "local" }),
  (error: unknown) => {
    console.log(`::warning::No shared turbo cache: ${error instanceof Error ? error.message : "unknown"}`);
    return {};
  },
);
// The command gets no credentials.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("AWS_")));
const child = spawn(command, args, { stdio: "inherit", env: { ...env, ...cache } });
child.once("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.once("close", (code) => {
  process.exitCode = code ?? 1;
});
