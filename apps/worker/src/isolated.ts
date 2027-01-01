import { spawn } from "node:child_process";
import type { AgentUser } from "./environment.js";

const OUTPUT_LIMIT = 1500;
// More than is shown, so that a secret is whole when it is looked for.
const KEPT = 64_000;

// What a command of the agent gets, and what takes the secrets out of what it says.
export type Commands = { env: Record<string, string>; clean: (text: string) => string };

// If memory runs out, the kernel ends what the agent runs before the worker.
export const FIRST_TO_END = ["-n", "500", "--"];

// Processes of its own, which all end with it. It sees no others, and so not their environment.
export const OWN_PROCESSES = [
  "bwrap",
  "--bind", "/", "/",
  "--dev-bind", "/dev", "/dev",
  "--proc", "/proc",
  "--unshare-pid",
  "--die-with-parent",
  "--",
];

export type Isolated = {
  ended: Promise<{ ok: boolean; output: string }>;
  stop(): void;
};

export function isolated(user: AgentUser, command: string[], { env, clean }: Commands): Isolated {
  const child = spawn("choom", [...FIRST_TO_END, ...OWN_PROCESSES, ...command], {
    cwd: user.workspace,
    env: env as NodeJS.ProcessEnv,
    uid: user.uid,
    gid: user.gid,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  const keep = (chunk: string) => {
    output = (output + chunk).slice(-KEPT);
  };
  child.stdout.setEncoding("utf8").on("data", keep);
  child.stderr.setEncoding("utf8").on("data", keep);

  return {
    ended: new Promise((resolve) => {
      child.once("error", (error) => resolve({ ok: false, output: error.message }));
      child.once("close", (code) => resolve({ ok: code === 0, output: clean(output).trim().slice(-OUTPUT_LIMIT) }));
    }),
    stop: () => void child.kill("SIGKILL"),
  };
}
