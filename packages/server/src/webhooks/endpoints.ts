import "server-only";
import { randomUUID } from "node:crypto";
import { changeSettings, readSettings } from "../settings";
import { adminClient } from "../supabase/admin";
import { seal } from "./seal";
import { createSecret } from "./sign";

// The endpoint of the admin that hears when the database does not answer. Its row is also in the settings of the backend, sealed as it
// is in the database, because nobody can read it there at that moment.
const ALERTED = "delta";
const STORED = "alerted_endpoint";

type Alerted = { bot_id: string; url: string; routine_key_sealed: string | null; signing_secret_sealed: string };

export async function keepAlertedEndpoint() {
  const admin = adminClient();
  const people = await admin.from("people").select("user_id").eq("is_admin", true).returns<{ user_id: string }[]>();
  if (people.error) throw new Error(`Loading the admin failed: ${people.error.code}`);
  const { data, error } = await admin
    .from("webhook_endpoints")
    .select("bot_id, url, routine_key_sealed, signing_secret_sealed, bot:clients!inner(owner_id)")
    .eq("name", ALERTED)
    .in("bot.owner_id", people.data.map(({ user_id }) => user_id))
    .order("updated_at", { ascending: false })
    .limit(1)
    .returns<Alerted[]>();
  if (error) throw new Error(`Loading the alerted endpoint failed: ${error.code}`);
  const stored = data.map(({ bot_id, url, routine_key_sealed, signing_secret_sealed }) =>
    JSON.stringify({ bot_id, url, routine_key_sealed, signing_secret_sealed } satisfies Alerted),
  );
  await changeSettings({ [STORED]: stored[0] ?? "" });
}

export async function alertedEndpoint() {
  const stored = (await readSettings())?.[STORED];
  return stored ? (JSON.parse(stored) as Alerted) : null;
}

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
  await keepAlertedEndpoint();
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
  await keepAlertedEndpoint();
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
  await keepAlertedEndpoint();
  return data.length > 0;
}
