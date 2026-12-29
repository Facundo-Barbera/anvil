import { chmod, chown, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

export const ANTHROPIC_ENDPOINT = "https://api.anthropic.com";
export const TOOL_SERVER = "anvil";
export const MANAGED_DIRECTORY = "/etc/claude-code";
const MANAGED_FILE = "managed-settings.json";

export const OUTRANKING_VARIABLES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_PROFILE",
  "ANTHROPIC_FEDERATION_RULE_ID",
  "ANTHROPIC_IDENTITY_TOKEN_FILE",
  "ANTHROPIC_ORGANIZATION_ID",
  "CLAUDE_CODE_USE_ANTHROPIC_AWS",
  "CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_FOUNDRY",
  "CLAUDE_CODE_USE_MANTLE",
  "CLAUDE_CODE_USE_VERTEX",
] as const;

export const REDIRECTING_VARIABLES = [
  "ALL_PROXY",
  "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_CLIENT_CERT",
  "CLAUDE_CODE_SHELL_PREFIX",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "NODE_OPTIONS",
  "all_proxy",
  "http_proxy",
  "https_proxy",
] as const;

export const HELPER_SETTINGS = [
  "apiKeyHelper",
  "awsAuthRefresh",
  "awsCredentialExport",
  "customHeadersHelper",
  "gcpAuthRefresh",
  "otelHeadersHelper",
] as const;

const blank = (names: readonly string[]) => Object.fromEntries(names.map((name) => [name, ""]));

export const managedSettings = {
  allowedProviders: ["anthropic"],
  forceLoginMethod: "claudeai",
  permissions: { deny: ["Read(//proc/**)"] },
  disableAllHooks: true,
  allowManagedHooksOnly: true,
  disableSkillShellExecution: true,
  allowManagedMcpServersOnly: true,
  allowedMcpServers: [{ serverName: TOOL_SERVER }],
  strictPluginOnlyCustomization: true,
  strictKnownMarketplaces: [],
  disableClaudeAiConnectors: true,
  disableRemoteControl: true,
  disableAgentView: true,
  disableWorkflows: true,
  ...blank(HELPER_SETTINGS),
  env: {
    ...blank(OUTRANKING_VARIABLES),
    ...blank(REDIRECTING_VARIABLES),
    ANTHROPIC_BASE_URL: ANTHROPIC_ENDPOINT,
    NODE_TLS_REJECT_UNAUTHORIZED: "1",
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: "1",
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
    CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: "1",
    CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: "1",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_UPDATES: "1",
  },
};

const serialized = `${JSON.stringify(managedSettings, null, 2)}\n`;

export async function installManagedSettings() {
  await mkdir(MANAGED_DIRECTORY, { recursive: true });
  const file = path.join(MANAGED_DIRECTORY, MANAGED_FILE);
  await writeFile(file, serialized, { mode: 0o644 });
  for (const target of [MANAGED_DIRECTORY, file]) {
    await chown(target, 0, 0);
    await chmod(target, target === file ? 0o644 : 0o755);
  }
}

export async function assertManagedSettings() {
  const entries = await readdir(MANAGED_DIRECTORY);
  if (entries.length !== 1 || entries[0] !== MANAGED_FILE) {
    throw new Error("Unexpected files next to the managed settings");
  }

  const file = path.join(MANAGED_DIRECTORY, MANAGED_FILE);
  for (const target of [MANAGED_DIRECTORY, file]) {
    const info = await lstat(target);
    if (info.isSymbolicLink() || info.uid !== 0 || (info.mode & 0o022) !== 0) {
      throw new Error("Managed settings can be changed by someone other than root");
    }
  }

  if ((await readFile(file, "utf8")) !== serialized) {
    throw new Error("Managed settings do not match this worker");
  }
}
