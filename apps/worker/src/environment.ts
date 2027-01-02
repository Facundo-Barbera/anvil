import { execFile } from "node:child_process";
import { readdir, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { desktopPort } from "@anvil/protocol";
import { OUTRANKING_VARIABLES, REDIRECTING_VARIABLES } from "./managed-settings.js";

const run = promisify(execFile);

export const DISPLAY = `:${desktopPort - 5900}`;

export type AgentUser = { uid: number; gid: number; home: string; workspace: string };

const CREDENTIAL_PATHS = [
  ".claude.json",
  ".claude/.claude.json",
  ".claude/.credentials.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".config/anthropic",
];

const FORBIDDEN = new Set<string>([
  ...OUTRANKING_VARIABLES,
  ...REDIRECTING_VARIABLES,
  "ANTHROPIC_BASE_URL",
]);

const isForbidden = (name: string) =>
  FORBIDDEN.has(name) ||
  name.startsWith("AWS_") ||
  /^(ANTHROPIC|CLAUDE)_.*(KEY|TOKEN|URL|SOCKET|HEADERS|DESCRIPTOR|HELPER)/.test(name);

export async function removeOutranking(user: AgentUser) {
  for (const name of Object.keys(process.env)) {
    if (isForbidden(name)) delete process.env[name];
  }
  await Promise.all(
    CREDENTIAL_PATHS.map((entry) => rm(path.join(user.home, entry), { recursive: true, force: true })),
  );
}

async function exists(target: string) {
  const siblings = await readdir(path.dirname(target)).catch(() => [] as string[]);
  return siblings.includes(path.basename(target));
}

export async function assertNothingOutranks(user: AgentUser) {
  const variable = Object.keys(process.env).find(isForbidden);
  if (variable) throw new Error(`${variable} would outrank the Claude token`);

  for (const entry of CREDENTIAL_PATHS) {
    if (await exists(path.join(user.home, entry))) {
      throw new Error(`${entry} could outrank the Claude token`);
    }
  }
}

export async function assertProcessIsolation(user: AgentUser) {
  await run("socat", ["-V"], { env: { PATH: "/usr/bin:/bin" } }).catch(() => {
    throw new Error("socat is missing, so the agent could not run commands");
  });
  await run("bwrap", ["--ro-bind", "/", "/", "--unshare-pid", "--proc", "/proc", "true"], {
    uid: user.uid,
    gid: user.gid,
    env: { PATH: "/usr/bin:/bin" },
  }).catch(() => {
    throw new Error("Commands cannot be isolated from the Claude process on this machine");
  });
}

export const commandEnvironment = (user: AgentUser, desktop: boolean, repository: string | null): Record<string, string> => ({
  // The tools of the repository come last, so that none of them hides one of the system.
  // Those that its environment declares take the place of the ones in /usr/local, and never of one of the system: see
  // scripts/apply-environment.sh.
  PATH: `/opt/anvil-environment/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin:${user.workspace}/node_modules/.bin`,
  HOME: user.home,
  USER: "anvil-agent",
  LANG: "C.UTF-8",
  ...(desktop ? { DISPLAY } : {}),
  // gh does not recognize the address that git uses.
  ...(repository ? { GH_REPO: repository } : {}),
});

export function agentEnvironment(
  user: AgentUser,
  desktop: boolean,
  repository: string | null,
  claudeToken: string,
  secretsFile: string | null,
): Record<string, string> {
  return {
    ...commandEnvironment(user, desktop, repository),
    CLAUDE_CONFIG_DIR: path.join(user.home, ".claude"),
    CLAUDE_CODE_OAUTH_TOKEN: claudeToken,
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
    // The first turn waits until the server with the tools of anvil has answered.
    MCP_CONNECTION_NONBLOCKING: "0",
    ...(secretsFile ? { CLAUDE_ENV_FILE: secretsFile } : {}),
  };
}
