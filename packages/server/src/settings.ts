import "server-only";
import { backendSettings } from "@anvil/protocol";
import { once } from "./once";
import { awsAccess } from "./router/aws";

const parameters = once(async () => {
  const { SSMClient, ...commands } = await import("@aws-sdk/client-ssm");
  return { ...commands, client: new SSMClient(awsAccess()) };
});

// What the owner keeps only in Vercel and the backend needs too. The website stores it in AWS when it changed, so that
// every value still has one place where it is changed.
const SHARED = [
  "DATABASE_URL",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "ANVIL_AWS_BACKEND_URL",
  "ANVIL_WORKER_TICKET_KEY",
  "ANVIL_WORKER_RELEASE_URL",
  "ANVIL_WORKER_RELEASE_SHA256",
  "ANVIL_WEBHOOK_HOSTS",
  "ANVIL_WEBHOOK_SEALING_KEY",
  "ANVIL_EMAIL_FROM",
  "GITHUB_WEBHOOK_SECRET",
  "RESEND_API_KEY",
];

// The rehearsal has settings of its own, so that it never changes those of production.
const stored = () => process.env.ANVIL_SETTINGS_NAME ?? backendSettings;

// Null before the website stored any.
export async function readSettings() {
  const { client, GetParameterCommand, ParameterNotFound } = await parameters();
  try {
    const { Parameter } = await client.send(new GetParameterCommand({ Name: stored(), WithDecryption: true }));
    return JSON.parse(Parameter?.Value ?? "{}") as Record<string, string>;
  } catch (error) {
    if (error instanceof ParameterNotFound) return null;
    throw error;
  }
}

async function write(settings: Record<string, string | undefined>) {
  const { client, PutParameterCommand } = await parameters();
  await client.send(new PutParameterCommand({ Name: stored(), Value: JSON.stringify(settings), Type: "SecureString", Overwrite: true }));
}

export const storeSettings = () => write(Object.fromEntries(SHARED.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : []))));

export async function changeSettings(changes: Record<string, string>) {
  const before = await readSettings();
  if (Object.entries(changes).some(([name, value]) => before?.[name] !== value)) await write({ ...before, ...changes });
}

// What was stored last, in place of what there was before.
export async function takeSettings() {
  const settings = await readSettings();
  if (!settings) return false;
  for (const name of SHARED) {
    if (settings[name] === undefined) delete process.env[name];
    else process.env[name] = settings[name];
  }
  return true;
}
