import "server-only";
import { artifactStore } from "../artifacts";
import { environmentStore } from "../environments";
import { gitHubRepositories } from "../github/server";
import { machineCleanup } from "../machines/cleanup";
import { machinesControl } from "../machines/control";
import { mockupFiles } from "../mockups/files";
import { turnPlans } from "../plans/turns";
import { devServers } from "../servers";
import { threadQueue } from "../threads/queue";
import { accountSecretAccess, accountSecretStore, awsAccess, e2eTokenHash, invoker, secretStore, threadStorageAccess, turnSecretAccess } from "./aws";
import { later, wake } from "../later";
import { createRouter } from "./router";

const GITHUB_ACTION = "ANVIL_AWS_GITHUB_ACTION_NAME";

const VARIABLES = {
  ticketKey: "ANVIL_WORKER_TICKET_KEY",
  // Machines ask the backend itself. Its address on the website is for those who knew that one.
  url: "ANVIL_AWS_BACKEND_URL",
  claudeRole: "ANVIL_AWS_CLAUDE_TOKEN_ROLE_ARN",
  claudeSecret: "ANVIL_AWS_CLAUDE_TOKEN_SECRET_ARN",
  secretsRole: "ANVIL_AWS_SECRETS_ROLE_ARN",
  storageRole: "ANVIL_AWS_THREAD_STORAGE_ROLE_ARN",
  bucket: "ANVIL_AWS_FILES_BUCKET",
  machines: "ANVIL_AWS_MACHINES_NAME",
  releaseUrl: "ANVIL_WORKER_RELEASE_URL",
  releaseSha256: "ANVIL_WORKER_RELEASE_SHA256",
} as const;

type Settings = Record<keyof typeof VARIABLES, string>;

function readSettings(): Settings | null {
  const names = Object.entries(VARIABLES);
  const values = names.map(([key, name]) => [key, process.env[name]?.trim() ?? ""] as const);
  const missing = names.filter((_, index) => !values[index]?.[1]).map(([, name]) => name);
  if (!missing.length) return Object.fromEntries(values) as Settings;
  if (missing.length < names.length) console.error(`Machines are off. Missing: ${missing.join(", ")}`);
  return null;
}

const threadChanged = () => wake({ kind: "webhooks" });

function connect(settings: Settings) {
  const access = awsAccess();
  const queue = threadQueue(threadChanged);
  const machines = machinesControl(access, settings.machines, queue);
  const artifacts = artifactStore(access, settings.bucket);
  const storage = threadStorageAccess(access, {
    roleArn: settings.storageRole,
    bucket: settings.bucket,
  });
  const functionName = process.env[GITHUB_ACTION]?.trim();
  const repositories = functionName ? gitHubRepositories(access, { functionName, storage, url: settings.url }) : null;
  const secrets = turnSecretAccess(access, settings.secretsRole);
  const environments = environmentStore(access, settings.bucket);
  const boot = {
    ticketKey: settings.ticketKey,
    url: settings.url,
    release: { url: settings.releaseUrl, sha256: settings.releaseSha256 },
  };
  const servers = devServers({ ...boot, invoke: invoker(access, settings.machines).ask, environments, secrets, repositories, later });
  const router = createRouter({
    ...boot,
    queue,
    machines,
    accounts: accountSecretAccess(access, {
      roleArn: settings.claudeRole,
      secretArn: settings.claudeSecret,
    }),
    secrets,
    storage,
    artifacts,
    environments,
    servers,
    later,
    plans: turnPlans(threadChanged),
    repositories,
  });
  return {
    queue,
    machines,
    artifacts,
    mockups: mockupFiles(access, settings.bucket, settings.ticketKey),
    repositories,
    accountSecrets: accountSecretStore(access, settings.claudeSecret),
    secrets: secretStore(access),
    router,
    servers,
    cleanup: machineCleanup(queue, router.saveBoot, servers),
    e2eTokenHash: e2eTokenHash(access),
  };
}

let connected: { to: string; anvil: ReturnType<typeof connect> } | undefined;

// The backend gets other settings while it runs, such as a new worker, and then connects again.
export function connection() {
  const settings = readSettings();
  if (!settings) return null;
  const to = JSON.stringify(settings);
  if (connected?.to !== to) connected = { to, anvil: connect(settings) };
  return connected.anvil;
}
