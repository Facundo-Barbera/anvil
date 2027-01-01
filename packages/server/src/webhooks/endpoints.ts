import "server-only";
import { row, rows } from "../database/client";
import { sql } from "../database/sql";
import { randomUUID } from "node:crypto";
import { refusalOf } from "../passing";
import { changeSettings, readSettings } from "../settings";
import { seal } from "./seal";
import { createSecret } from "./sign";

// The endpoint of the admin that hears when the database does not answer. Its row is also in the settings of the backend, sealed as it
// is in the database, because nobody can read it there at that moment.
const ALERTED = "delta";
const STORED = "alerted_endpoint";

type Alerted = { bot_id: string; url: string; routine_key_sealed: string | null; signing_secret_sealed: string };

export async function keepAlertedEndpoint() {
  const found = await rows<Alerted>("Loading the alerted endpoint", sql`
    select e.bot_id, e.url, e.routine_key_sealed, e.signing_secret_sealed
    from webhook_endpoints e join clients c on c.id = e.bot_id join people p on p.user_id = c.owner_id
    where e.name = ${ALERTED} and p.is_admin order by e.updated_at desc limit 1`);
  const stored = found.map(({ bot_id, url, routine_key_sealed, signing_secret_sealed }) =>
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
  type Row = { id: string; bot_id: string; name: string | null; url: string; routine_key_sealed: string | null; updated_at: string };
  const endpoints = await rows<Row>("Loading the webhook endpoints", sql`
    select id, bot_id, name, url, routine_key_sealed, updated_at from webhook_endpoints where bot_id = any(${botIds}) order by updated_at`);
  return endpoints.map(({ routine_key_sealed, ...endpoint }) => ({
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
  const written = await row("Saving the webhook endpoint", sql`
    insert into webhook_endpoints (id, bot_id, name, url, routine_key_sealed, signing_secret_sealed, updated_at)
    values (${known?.id ?? randomUUID()}, ${botId}, ${saved.name}, ${url}, ${authHeader ? seal(authHeader, `${botId}:routine_key`) : null}, ${seal(secret, `${botId}:signing_secret`)}, now())
    on conflict (id) do update set name = excluded.name, url = excluded.url, routine_key_sealed = excluded.routine_key_sealed,
      signing_secret_sealed = excluded.signing_secret_sealed, updated_at = excluded.updated_at
    returning id`).catch((error) => {
    if (refusalOf(error).code === "23505") return null;
    throw error;
  });
  if (!written) return null;
  await keepAlertedEndpoint();
  return { ...saved, signing_secret: secret };
}

export async function replaceSecret(botId: string, endpointId: string) {
  const secret = createSecret();
  const replaced = await row("Replacing the webhook secret", sql`
    update webhook_endpoints set signing_secret_sealed = ${seal(secret, `${botId}:signing_secret`)} where id = ${endpointId} and bot_id = ${botId} returning id`);
  await keepAlertedEndpoint();
  return replaced ? secret : null;
}

export async function removeEndpoint(botId: string, endpointId: string) {
  const removed = await row("Removing the webhook endpoint", sql`delete from webhook_endpoints where bot_id = ${botId} and id = ${endpointId} returning id`);
  await keepAlertedEndpoint();
  return removed !== null;
}
