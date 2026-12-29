import "server-only";
import { EC2Client } from "@aws-sdk/client-ec2";
import { S3Client } from "@aws-sdk/client-s3";
import { awsCredentialsProvider } from "@vercel/oidc-aws-credentials-provider";
import { ec2Fleet, s3SavedTurns } from "@/app/api/internal/aws";
import { createLifecycle, everyBoot } from "@/app/api/internal/lifecycle";
import { gitHubRepositories } from "@/lib/github/server";
import { ORIGIN } from "@/lib/mcp/links";
import { turnPlans } from "@/lib/plans/turns";
import { threadChanged } from "@/lib/threads/changed";
import { threadQueue } from "@/lib/threads/queue";
import { threadTurns } from "@/lib/threads/turns";
import { claudeSecretAccess, ec2Launcher, threadStorageAccess } from "./aws";
import { createBootData } from "./boot-data";
import { createRouter } from "./router";

const DEVSERVER_TEMPLATE = "ANVIL_AWS_DEVSERVER_TEMPLATE_ID";
const GITHUB_ACTION = "ANVIL_AWS_GITHUB_ACTION_NAME";
const REGION = "us-east-1";

const VARIABLES = {
  ticketKey: "ANVIL_WORKER_TICKET_KEY",
  appRole: "ANVIL_AWS_APP_ROLE_ARN",
  claudeRole: "ANVIL_AWS_CLAUDE_TOKEN_ROLE_ARN",
  claudeSecret: "ANVIL_AWS_CLAUDE_TOKEN_SECRET_ARN",
  storageRole: "ANVIL_AWS_THREAD_STORAGE_ROLE_ARN",
  bucket: "ANVIL_AWS_FILES_BUCKET",
  subnets: "ANVIL_AWS_WORKER_SUBNETS",
  codeTemplate: "ANVIL_AWS_CODE_TEMPLATE_ID",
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

function connect(settings: Settings) {
  const access = {
    region: REGION,
    credentials: awsCredentialsProvider({
      roleArn: settings.appRole,
      clientConfig: { region: REGION },
    }),
  };
  const queue = threadQueue(threadChanged);
  const boots = createBootData({
    url: ORIGIN,
    ticketKey: settings.ticketKey,
    queue,
    release: {
      current: async () => ({ url: settings.releaseUrl, sha256: settings.releaseSha256 }),
    },
    everyBoot,
  });
  const lifecycle = createLifecycle({
    fleet: ec2Fleet(new EC2Client(access)),
    saved: s3SavedTurns(new S3Client(access), settings.bucket),
    turns: threadTurns(queue),
    boots,
    now: () => new Date(),
  });
  const storage = threadStorageAccess(access, {
    roleArn: settings.storageRole,
    bucket: settings.bucket,
  });
  const functionName = process.env[GITHUB_ACTION]?.trim();
  const router = createRouter({
    ticketKey: settings.ticketKey,
    queue,
    machines: ec2Launcher(access, {
      launchTemplates: { code: settings.codeTemplate, devserver: process.env[DEVSERVER_TEMPLATE]?.trim() },
      subnetIds: settings.subnets.split(",").map((subnet) => subnet.trim()).filter(Boolean),
    }),
    claude: claudeSecretAccess(access, {
      roleArn: settings.claudeRole,
      secretArn: settings.claudeSecret,
    }),
    storage,
    boots,
    lifecycle,
    plans: turnPlans(threadChanged),
    repositories: functionName ? gitHubRepositories(access, { functionName, storage }) : null,
  });
  return { queue, lifecycle, router };
}

let connected: ReturnType<typeof connect> | null | undefined;

export function connection() {
  if (connected === undefined) {
    const settings = readSettings();
    connected = settings && connect(settings);
  }
  return connected;
}
