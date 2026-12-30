import { spawn } from "node:child_process";
import type { AgentUser } from "./environment.js";

const OUTPUT_LIMIT = 1500;

// If memory runs out, the kernel ends what the agent runs before the worker.
export const FIRST_TO_END = ["-n", "500", "--"];

const SANDBOX = [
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

export function isolated(user: AgentUser, command: string[], env: Record<string, string>): Isolated {
  const child = spawn("choom", [...FIRST_TO_END, "bwrap", ...SANDBOX, ...command], {
    cwd: user.workspace,
    env: env as NodeJS.ProcessEnv,
    uid: user.uid,
    gid: user.gid,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let output = "";
  const keep = (chunk: string) => {
    output = (output + chunk).slice(-OUTPUT_LIMIT);
  };
  child.stdout.setEncoding("utf8").on("data", keep);
  child.stderr.setEncoding("utf8").on("data", keep);

  return {
    ended: new Promise((resolve) => {
      child.once("error", (error) => resolve({ ok: false, output: error.message }));
      child.once("close", (code) => resolve({ ok: code === 0, output: output.trim() }));
    }),
    stop: () => void child.kill("SIGKILL"),
  };
}
