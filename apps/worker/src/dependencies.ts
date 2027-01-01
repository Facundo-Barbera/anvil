import { stat } from "node:fs/promises";
import path from "node:path";
import type { AgentUser } from "./environment.js";
import { isolated, type Commands } from "./isolated.js";

const INSTALL = ["npm", "ci", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund"];

const changedAt = (file: string) => stat(file).then(({ mtimeMs, size }) => (size ? mtimeMs : 0), () => 0);

// Nothing when there was nothing to install, and the end of the output when it failed.
export type Installed = "nothing" | "done" | { output: string };

let installed = false;

async function install(user: AgentUser, command: string[], commands: Commands, signal: AbortSignal): Promise<Installed> {
  const started = Date.now();
  const running = isolated(user, command, commands);
  signal.addEventListener("abort", running.stop);
  const { ok, output } = await running.ended;
  signal.removeEventListener("abort", running.stop);
  const seconds = Math.round((Date.now() - started) / 1000);
  console.log(ok ? `Installed the dependencies in ${seconds} s` : `The dependencies were not installed: ${output}`);
  return ok ? "done" : { output };
}

// The install of a project that declares none, or null if there is nothing to install. npm writes its copy of the lockfile
// last, so an older one means that something is missing.
export async function automaticInstall(workspace: string) {
  const wanted = await changedAt(path.join(workspace, "package-lock.json"));
  const present = await changedAt(path.join(workspace, "node_modules/.package-lock.json"));
  return !wanted || present >= wanted ? null : INSTALL;
}

// Runs before the agent starts: its own commands cannot replace node_modules/.bin. Without it the agent can still work, so
// the agent does not hear of a failure.
export async function installDependencies(user: AgentUser, commands: Commands, signal: AbortSignal) {
  const command = await automaticInstall(user.workspace);
  if (!command || signal.aborted) return "nothing";
  return install(user, command, commands, signal);
}

// The command that a project declares takes its place. anvil does not know what it depends on, so it runs once while
// the worker lives, and again after the commits of others came in.
export async function installDeclared(user: AgentUser, command: string, commands: Commands, signal: AbortSignal, again = false) {
  if ((installed && !again) || signal.aborted) return "nothing";
  installed = true;
  return install(user, ["/bin/bash", "-c", command], commands, signal);
}
