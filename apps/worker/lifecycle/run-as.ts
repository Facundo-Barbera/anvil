import { execFile, spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { gitEnvironment } from "@anvil/git";

const execute = promisify(execFile);

export type AgentUser = { uid: number; gid: number };
export type Repo = { dir: string; gitDir?: string; user?: AgentUser };

const SAFE_CONFIG = [
  "core.fsmonitor=false",
  "core.hooksPath=/dev/null",
  "core.autocrlf=false",
  "gc.auto=0",
].flatMap((setting) => ["-c", setting]);

const ENVIRONMENT = {
  HOME: "/nonexistent",
  ...gitEnvironment(),
  GIT_AUTHOR_NAME: "anvil",
  GIT_AUTHOR_EMAIL: "checkpoint@anvil.invalid",
  GIT_COMMITTER_NAME: "anvil",
  GIT_COMMITTER_EMAIL: "checkpoint@anvil.invalid",
};

const settings = (repo: Repo, index?: string) => ({
  ...repo.user,
  cwd: repo.dir,
  maxBuffer: Infinity,
  env: {
    PATH: process.env.PATH,
    ...ENVIRONMENT,
    ...(index ? { GIT_INDEX_FILE: index } : {}),
  },
});

const gitArguments = (repo: Repo, args: string[]) => [
  ...SAFE_CONFIG,
  ...(repo.gitDir
    ? [`--git-dir=${repo.gitDir}`, `--work-tree=${repo.dir}`]
    : []),
  ...args,
];

export async function shell(repo: Repo, script: string, ...args: string[]) {
  const { stdout } = await execute(
    "/bin/sh",
    ["-ec", script, "sh", ...args],
    settings(repo),
  );
  return stdout;
}

// For a file in a folder that the agent can change.
export const writeAs = (repo: Repo, file: string, text: string) =>
  shell(repo, `mkdir -p "$(dirname "$1")" && printf '%s' "$2" > "$1"`, file, text);

export async function git(repo: Repo, args: string[], index?: string) {
  const { stdout } = await execute("git", gitArguments(repo, args), settings(repo, index));
  return stdout;
}

export async function gitLine(repo: Repo, args: string[], index?: string) {
  return (await git(repo, args, index)).trim();
}

export async function tryGit(repo: Repo, args: string[]) {
  return gitLine(repo, args).catch(() => null);
}

export const gitToFile = (repo: Repo, args: string[], path: string) =>
  toFile(repo, "git", gitArguments(repo, args), path);

export async function toFile(repo: Repo, command: string, args: string[], path: string) {
  const child = spawn(command, args, {
    ...settings(repo),
    stdio: ["ignore", "pipe", "ignore"],
  });
  const ended = new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`)),
    );
  });
  await Promise.all([pipeline(child.stdout, createWriteStream(path)), ended]);
}
