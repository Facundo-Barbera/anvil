import "server-only";
import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";
import { after } from "next/server";
import { artifactStore } from "@/lib/artifacts";
import { environmentStore } from "@/lib/environments";
import { gitHubRepositories } from "@/lib/github/server";
import { machineCleanup } from "@/lib/machines/cleanup";
import { machinesControl } from "@/lib/machines/control";
import { ORIGIN } from "@/lib/mcp/links";
import { turnPlans } from "@/lib/plans/turns";
import { devServers } from "@/lib/servers";
import { threadChanged } from "@/lib/threads/changed";
import { threadQueue } from "@/lib/threads/queue";
import { accountSecretAccess, accountSecretStore, e2eTokenHash, invoker, secretStore, threadStorageAccess, turnSecretAccess } from "./aws";
import { createRouter } from "./router";

const GITHUB_ACTION = "ANVIL_AWS_GITHUB_ACTION_NAME";
const REGION = "us-east-1";

const VARIABLES = {
  ticketKey: "ANVIL_WORKER_TICKET_KEY",
  cleanupToken: "ANVIL_SWEEPER_TOKEN",
  appRole: "ANVIL_AWS_APP_ROLE_ARN",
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

const later = (work: () => Promise<void>) =>
  after(() => work().catch((error: unknown) => console.error("A start could not be followed", error instanceof Error ? error.message : "unknown")));

function connect(settings: Settings) {
  const access = {
    region: REGION,
    credentials: awsCredentialsProvider({
      roleArn: settings.appRole,
      clientConfig: { region: REGION },
    }),
  };
  const queue = threadQueue(threadChanged);
  const machines = machinesControl(access, settings.machines, queue);
  const artifacts = artifactStore(access, settings.bucket);
  const storage = threadStorageAccess(access, {
    roleArn: settings.storageRole,
    bucket: settings.bucket,
  });
  const functionName = process.env[GITHUB_ACTION]?.trim();
  const repositories = functionName ? gitHubRepositories(access, { functionName, storage }) : null;
  const secrets = turnSecretAccess(access, settings.secretsRole);
  const environments = environmentStore(access, settings.bucket);
  const boot = {
    ticketKey: settings.ticketKey,
    url: ORIGIN,
    release: { url: settings.releaseUrl, sha256: settings.releaseSha256 },
  };
  const servers = devServers({ ...boot, invoke: invoker(access, settings.machines), environments, secrets, repositories, later });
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
    repositories,
    accountSecrets: accountSecretStore(access, settings.claudeSecret),
    secrets: secretStore(access),
    router,
    servers,
    cleanup: machineCleanup(queue, router.saveBoot, servers),
    e2eTokenHash: e2eTokenHash(access),
  };
}

let connected: ReturnType<typeof connect> | null | undefined;

export function connection() {
  if (connected === undefined) {
    const settings = readSettings();
    connected = settings && connect(settings);
  }
  return connected;
}
