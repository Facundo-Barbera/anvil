import "server-only";
import { adminClient } from "../supabase/admin";
import { seal } from "./seal";
import { createSecret } from "./sign";

export const allowedHosts = () =>
  (process.env.ANVIL_WEBHOOK_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);

export function isAllowedUrl(value: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  const hosts = allowedHosts();
  return (
    url.protocol === "https:" && !url.username && !url.password && (hosts.includes("*") || hosts.includes(url.host))
  );
}

export async function listEndpoints(botIds: string[]) {
  const { data, error } = await adminClient()
    .from("webhook_endpoints")
    .select("bot_id, url, routine_key_sealed, updated_at")
    .in("bot_id", botIds);
  if (error) throw new Error(`Loading the webhook endpoints failed: ${error.code}`);
  return data.map(({ routine_key_sealed, ...endpoint }) => ({
    ...endpoint,
    has_auth_header: routine_key_sealed !== null,
  }));
}

export async function saveEndpoint(botId: string, url: string, authHeader?: string) {
  const secret = createSecret();
  const { error } = await adminClient()
    .from("webhook_endpoints")
    .upsert({
      bot_id: botId,
      url,
      routine_key_sealed: authHeader ? seal(authHeader, `${botId}:routine_key`) : null,
      signing_secret_sealed: seal(secret, `${botId}:signing_secret`),
      updated_at: new Date().toISOString(),
    });
  if (error) throw new Error(`Saving the webhook endpoint failed: ${error.code}`);
  return secret;
}

export async function replaceSecret(botId: string) {
  const secret = createSecret();
  const { data, error } = await adminClient()
    .from("webhook_endpoints")
    .update({ signing_secret_sealed: seal(secret, `${botId}:signing_secret`) })
    .eq("bot_id", botId)
    .select("bot_id");
  if (error) throw new Error(`Replacing the webhook secret failed: ${error.code}`);
  return data.length ? secret : null;
}

export async function removeEndpoint(botId: string) {
  const { data, error } = await adminClient()
    .from("webhook_endpoints")
    .delete()
    .eq("bot_id", botId)
    .select("bot_id");
  if (error) throw new Error(`Removing the webhook endpoint failed: ${error.code}`);
  return data.length > 0;
}
