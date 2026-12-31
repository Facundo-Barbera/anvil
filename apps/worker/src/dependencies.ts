import { stat } from "node:fs/promises";
import path from "node:path";
import type { AgentUser } from "./environment.js";
import { isolated, type Commands } from "./isolated.js";

const INSTALL = ["npm", "ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"];

const changedAt = (file: string) => stat(file).then(({ mtimeMs, size }) => (size ? mtimeMs : 0), () => 0);

let installed = false;

async function install(user: AgentUser, command: string[], commands: Commands, signal: AbortSignal) {
  const started = Date.now();
  const running = isolated(user, command, commands);
  signal.addEventListener("abort", running.stop);
  const { ok, output } = await running.ended;
  signal.removeEventListener("abort", running.stop);
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(ok ? `Installed the dependencies in ${seconds} s` : `The dependencies were not installed: ${output}`);
  return ok ? null : output;
}

// Installs what the lockfile of npm asks for, before the agent starts: its own commands cannot replace
// node_modules/.bin. npm writes its copy of the lockfile last, so an older one means there is something to install.
// Without it the agent can still work, so a failure is only told in the log.
export async function installDependencies(user: AgentUser, commands: Commands, signal: AbortSignal) {
  const wanted = await changedAt(path.join(user.workspace, "package-lock.json"));
  const present = await changedAt(path.join(user.workspace, "node_modules/.package-lock.json"));
  if (!wanted || present >= wanted || signal.aborted) return;
  await install(user, INSTALL, commands, signal);
}

// The command that a project declares takes its place. anvil does not know what it depends on, so it runs once while
// the worker lives, and again after the commits of others came in. Returns the end of its output when it failed.
export async function installDeclared(user: AgentUser, command: string, commands: Commands, signal: AbortSignal, again = false) {
  if ((installed && !again) || signal.aborted) return null;
  installed = true;
  return install(user, ["/bin/bash", "-c", command], commands, signal);
}
