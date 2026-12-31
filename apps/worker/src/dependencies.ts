import { stat } from "node:fs/promises";
import path from "node:path";
import type { AgentUser } from "./environment.js";
import { isolated, type Commands } from "./isolated.js";

const INSTALL = ["npm", "ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"];

const changedAt = (file: string) => stat(file).then(({ mtimeMs, size }) => (size ? mtimeMs : 0), () => 0);

// Installs what the lockfile of npm asks for, before the agent starts: its own commands cannot replace
// node_modules/.bin. npm writes its copy of the lockfile last, so an older one means there is something to install.
// Without it the agent can still work, so a failure is only told in the log.
export async function installDependencies(user: AgentUser, commands: Commands, signal: AbortSignal) {
  const wanted = await changedAt(path.join(user.workspace, "package-lock.json"));
  const installed = await changedAt(path.join(user.workspace, "node_modules/.package-lock.json"));
  if (!wanted || installed >= wanted || signal.aborted) return;

  const started = Date.now();
  const install = isolated(user, INSTALL, commands);
  signal.addEventListener("abort", install.stop);
  const { ok, output } = await install.ended;
  signal.removeEventListener("abort", install.stop);
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(ok ? `Installed the dependencies in ${seconds} s` : `The dependencies were not installed: ${output}`);
}
