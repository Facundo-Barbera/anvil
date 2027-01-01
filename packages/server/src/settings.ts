import "server-only";
import { backendSettings } from "@anvil/protocol";
import { once } from "./once";
import { awsAccess } from "./router/aws";

const parameters = once(async () => {
  const { SSMClient, ...commands } = await import("@aws-sdk/client-ssm");
  return { ...commands, client: new SSMClient(awsAccess()) };
});

// What the owner keeps only in Vercel and the backend needs too. The website stores it in AWS after each release, so that
// every value still has one place where it is changed.
const SHARED = [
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

export async function storeSettings() {
  const { client, PutParameterCommand } = await parameters();
  const known = Object.fromEntries(SHARED.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));
  await client.send(
    new PutParameterCommand({ Name: backendSettings, Value: JSON.stringify(known), Type: "SecureString", Overwrite: true }),
  );
}

// What was stored last, in place of what there was before.
export async function takeSettings() {
  const { client, GetParameterCommand, ParameterNotFound } = await parameters();
  try {
    const { Parameter } = await client.send(new GetParameterCommand({ Name: backendSettings, WithDecryption: true }));
    const stored = JSON.parse(Parameter?.Value ?? "{}") as Record<string, string>;
    for (const name of SHARED) {
      if (stored[name] === undefined) delete process.env[name];
      else process.env[name] = stored[name];
    }
    return true;
  } catch (error) {
    if (error instanceof ParameterNotFound) return false;
    throw error;
  }
}
