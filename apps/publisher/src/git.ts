import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitEnvironment } from "@anvil/git";

const run = promisify(execFile);

export async function git(cwd: string, args: string[], token?: string) {
  const { stdout } = await run("git", args, {
    cwd,
    maxBuffer: Infinity,
    env: {
      NODE_ENV: process.env.NODE_ENV,
      PATH: process.env.PATH,
      HOME: cwd,
      ...gitEnvironment(token),
    },
  });
  return stdout.trim();
}
