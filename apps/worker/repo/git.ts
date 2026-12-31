import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitEnvironment, IDENTITY } from "@anvil/git";
import { gitHubRelay } from "@anvil/protocol";

const run = promisify(execFile);

export type Identity = { uid: number; gid: number };

export async function installIdentity() {
  for (const [key, value] of Object.entries(IDENTITY)) await run("git", ["config", "--system", key, value]);
}

// The address that people know, and the one where the machine reads it.
export const gitHubAddress = (repository: string) => `https://github.com/${repository}`;
export const relayAddress = (repository: string) => `${gitHubRelay.url}/${repository}`;

// For the git of the agent. The one of the worker reads no settings of the system, and names the relay itself.
export const installRelay = (repository: string) =>
  run("git", ["config", "--system", `url.${relayAddress(repository)}.insteadOf`, gitHubAddress(repository)]);

// Without a user it runs as the worker, which is only for folders the agent cannot write to.
export async function git(cwd: string, args: string[], user?: Identity) {
  const { stdout } = await run("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args], {
    cwd,
    ...user,
    maxBuffer: Infinity,
    env: {
      NODE_ENV: process.env.NODE_ENV,
      PATH: process.env.PATH,
      HOME: "/nonexistent",
      ...gitEnvironment(),
    },
  });
  return stdout.trim();
}
