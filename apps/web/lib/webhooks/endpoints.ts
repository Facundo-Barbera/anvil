import "server-only";
import { randomUUID } from "node:crypto";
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
    .select("id, bot_id, name, url, routine_key_sealed, updated_at")
    .in("bot_id", botIds)
    .order("updated_at")
    .returns<{ id: string; bot_id: string; name: string | null; url: string; routine_key_sealed: string | null; updated_at: string }[]>();
  if (error) throw new Error(`Loading the webhook endpoints failed: ${error.code}`);
  return data.map(({ routine_key_sealed, ...endpoint }) => ({
    ...endpoint,
    has_auth_header: routine_key_sealed !== null,
  }));
}

// A known name with a new url is the same endpoint, so its waiting events go to the new url. Null when the url or the
// name is that of another endpoint of the bot.
export async function saveEndpoint(botId: string, { url, name, authHeader }: { url: string; name?: string; authHeader?: string }) {
  const own = await listEndpoints([botId]);
  const known = own.find((endpoint) => endpoint.name !== null && endpoint.name === name) ?? own.find((endpoint) => endpoint.url === url);
  const secret = createSecret();
  const saved = { name: name ?? known?.name ?? null, url };
  const { error } = await adminClient()
    .from("webhook_endpoints")
    .upsert({
      id: known?.id ?? randomUUID(),
      bot_id: botId,
      ...saved,
      routine_key_sealed: authHeader ? seal(authHeader, `${botId}:routine_key`) : null,
      signing_secret_sealed: seal(secret, `${botId}:signing_secret`),
      updated_at: new Date().toISOString(),
    });
  if (error?.code === "23505") return null;
  if (error) throw new Error(`Saving the webhook endpoint failed: ${error.code}`);
  return { ...saved, signing_secret: secret };
}

export async function replaceSecret(botId: string, endpointId: string) {
  const secret = createSecret();
  const { data, error } = await adminClient()
    .from("webhook_endpoints")
    .update({ signing_secret_sealed: seal(secret, `${botId}:signing_secret`) })
    .eq("id", endpointId)
    .select("id");
  if (error) throw new Error(`Replacing the webhook secret failed: ${error.code}`);
  return data.length ? secret : null;
}

export async function removeEndpoint(botId: string, endpointId: string) {
  const { data, error } = await adminClient()
    .from("webhook_endpoints")
    .delete()
    .eq("bot_id", botId)
    .eq("id", endpointId)
    .select("id");
  if (error) throw new Error(`Removing the webhook endpoint failed: ${error.code}`);
  return data.length > 0;
}
