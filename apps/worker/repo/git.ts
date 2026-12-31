import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitEnvironment, IDENTITY } from "@anvil/git";

const run = promisify(execFile);

export type Identity = { uid: number; gid: number };

export async function installIdentity() {
  for (const [key, value] of Object.entries(IDENTITY)) await run("git", ["config", "--system", key, value]);
}

// Without a user it runs as the worker, which is only for folders the agent cannot write to.
export async function git(cwd: string, args: string[], user?: Identity, token?: string) {
  const { stdout } = await run("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], {
    cwd,
    ...user,
    maxBuffer: Infinity,
    env: {
      NODE_ENV: process.env.NODE_ENV,
      PATH: process.env.PATH,
      HOME: "/nonexistent",
      ...gitEnvironment(token),
    },
  });
  return stdout.trim();
}
