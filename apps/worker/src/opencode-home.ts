import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { shell, toFile, writeAs } from "../lifecycle/index.js";
import { commandEnvironment, type AgentUser } from "./environment.js";
import type { KeyRelay } from "./opencode-relay.js";

export const OPENCODE = "/opt/opencode/opencode";
const INSTALL = fileURLToPath(new URL("../../scripts/opencode.sh", import.meta.url));
const SHELL = fileURLToPath(new URL("../setup/opencode/bash", import.meta.url));
const DATABASE_SCRIPT = fileURLToPath(new URL("./opencode-database.js", import.meta.url));

// Apart from what the agent would have if it ran OpenCode itself.
const homeOf = (user: AgentUser) => path.join(user.home, ".anvil", "opencode");
const dataOf = (user: AgentUser) => path.join(homeOf(user), "data", "opencode");
const databaseOf = (user: AgentUser) => path.join(dataOf(user), "opencode.db");
const instructionsOf = (user: AgentUser) => path.join(homeOf(user), "instructions.md");
const asAgent = (user: AgentUser) => ({ dir: user.home, user: { uid: user.uid, gid: user.gid } });

const hasDatabase = async (user: AgentUser) => (await shell(asAgent(user), 'if [ -f "$1" ]; then echo yes; fi', databaseOf(user))).trim() === "yes";

const onDatabase = (user: AgentUser, action: "copy" | "forget", ...more: string[]) =>
  shell(asAgent(user), 'exec "$@"', process.execPath, "--no-warnings", DATABASE_SCRIPT, action, databaseOf(user), ...more);

// Where OpenCode keeps its conversations. The copy is whole even if OpenCode was killed in the middle of a write.
export const conversationsOf = (user: AgentUser) => ({
  async copy(file: string) {
    if (!(await hasDatabase(user))) return false;
    const copy = path.join(homeOf(user), "copy.db");
    await onDatabase(user, "copy", copy);
    await toFile(asAgent(user), "cat", [copy], file);
    await shell(asAgent(user), 'rm -f "$1"', copy);
    return true;
  },
  async place(file: string) {
    await shell(asAgent(user), 'mkdir -p "$(dirname "$2")" && rm -f "$2" "$2-wal" "$2-shm" && cat "$1" > "$2"', file, databaseOf(user));
  },
});

export async function installOpenCode(signal: AbortSignal) {
  try {
    await promisify(execFile)("bash", [INSTALL], { signal });
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(`OpenCode could not be installed on this machine: ${error instanceof Error ? error.message.trim().split("\n").at(-1) : "unknown"}`);
  }
}

// Before every start: no login or setting that somebody saved there, and what the agent is told about its machine.
export async function prepareOpenCode(user: AgentUser, instructions: string) {
  await shell(asAgent(user), 'rm -rf "$1/config" "$2/auth.json"', homeOf(user), dataOf(user));
  if (await hasDatabase(user)) await onDatabase(user, "forget");
  await writeAs(asAgent(user), instructionsOf(user), instructions);
}

// The relay has the key of the account. Without one there is none.
type Start = { user: AgentUser; relay: KeyRelay | null; desktop: boolean; repository: string | null; secretsFile: string | null; planning: boolean };

const deny = (action: string) => ({ action, resource: "*", effect: "deny" });

export function openCodeEnvironment({ user, relay, desktop, repository, secretsFile, planning }: Start): Record<string, string> {
  const home = homeOf(user);
  const settings = {
    permissions: [
      { action: "*", resource: "*", effect: "allow" },
      // Nobody answers a question. OpenCode ends a turn before its helpers do, and hides the tools of anvil behind execute.
      deny("question"),
      deny("subagent"),
      deny("execute"),
      // Their models are at other addresses than those of the relay, which would not pass the key on.
      deny("generate_*"),
      deny("classify"),
      // What these start ends with the machine, and nobody sees it.
      deny("automation_*"),
      deny("opencode_session_*"),
      ...(planning ? [deny("edit")] : []),
    ],
    snapshots: false,
    update: "disable",
    share: "disabled",
    shell: SHELL,
    instructions: [instructionsOf(user)],
    ...(relay ? { providers: { opencode: { settings: { baseURL: relay.url } } } } : {}),
  };
  return {
    ...commandEnvironment(user, desktop, repository),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_STATE_HOME: path.join(home, "state"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    OPENCODE_CONFIG_CONTENT: JSON.stringify(settings),
    OPENCODE_DISABLE_PROJECT_CONFIG: "1",
    ...(relay ? { OPENCODE_API_KEY: relay.token } : {}),
    ...(secretsFile ? { ANVIL_BEFORE_COMMAND: secretsFile } : {}),
  };
}
