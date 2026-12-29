import { spawn } from "node:child_process";
import type { ToolContext } from "../contracts/pr12.js";

const LOG_LIMIT = 5 * 1024 * 1024;

type Options = {
  signal?: AbortSignal;
  input?: string;
  onOutput?: (chunk: string) => void;
};

export type Result = { ok: boolean; log: string };
export type Docker = (args: string[], options?: Options) => Promise<Result>;

function tail() {
  const chunks: Buffer[] = [];
  let size = 0;
  let cut = false;
  return {
    add(chunk: Buffer) {
      chunks.push(chunk);
      size += chunk.length;
      while (chunks.length > 1 && size - chunks[0]!.length >= LOG_LIMIT) {
        size -= chunks.shift()!.length;
        cut = true;
      }
    },
    read: () => `${cut ? "[earlier lines were dropped]\n" : ""}${Buffer.concat(chunks).toString("utf8")}`,
  };
}

export function dockerAs(agent: ToolContext["agent"]): Docker {
  const identity = process.getuid?.() === 0 ? { uid: agent.uid, gid: agent.gid } : {};
  const env = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: agent.home,
    LANG: "C.UTF-8",
  } as Partial<NodeJS.ProcessEnv> as NodeJS.ProcessEnv;

  return (args, { signal, input = "", onOutput } = {}) =>
    new Promise((resolve) => {
      const log = tail();
      const child = spawn("docker", args, { cwd: agent.workspace, env, signal, ...identity });
      if (onOutput) child.stdout.setEncoding("utf8").on("data", onOutput);
      else child.stdout.on("data", log.add);
      child.stderr.on("data", log.add);
      child.stdin.on("error", () => {});
      child.stdin.end(input);
      child.on("error", (error) => log.add(Buffer.from(`${error.message}\n`)));
      child.on("close", (code) => resolve({ ok: code === 0, log: log.read() }));
    });
}
