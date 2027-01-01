import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const SCRIPT = fileURLToPath(new URL("../../scripts/apply-environment.sh", import.meta.url));
// Written by the script, also on the machine that builds an image, when everything worked.
const APPLIED = "/opt/anvil-environment/.key";
const LOG = "/var/log/anvil-environment.log";
const SHOWN = 3000;

let failed: { key: string; log: string } | null = null;

// Puts the environment of the project on this machine, once. A machine that started from its image has it already.
// Without it the agent can still work, so a failure is the end of the log, and fresh when it was not told before.
export async function applyTemplate({ key, url }: { key: string; url: string }, signal: AbortSignal): Promise<"present" | "applied" | { log: string; fresh: boolean }> {
  if (failed?.key === key) return { log: failed.log, fresh: false };
  if ((await readFile(APPLIED, "utf8").catch(() => "")).trim() === key) {
    console.log("The environment is on this machine");
    return "present";
  }
  const started = Date.now();
  try {
    await promisify(execFile)("bash", [SCRIPT, key, url], { signal });
    console.log(`Applied the environment in ${Math.round((Date.now() - started) / 1000)} s`);
    return "applied";
  } catch (error) {
    signal.throwIfAborted();
    const log = await readFile(LOG, "utf8").catch(() => (error instanceof Error ? error.message : "Unknown error"));
    failed = { key, log: log.trim().slice(-SHOWN) };
    console.error(`The environment was not applied: ${failed.log}`);
    return { log: failed.log, fresh: true };
  }
}
