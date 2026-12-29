import "server-only";
import { randomBytes } from "node:crypto";
import { adminClient } from "../supabase/admin";
import { seal } from "./seal";

export function isAllowedUrl(value: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  const hosts = (process.env.ANVIL_WEBHOOK_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);

  return url.protocol === "https:" && !url.username && !url.password && hosts.includes(url.host);
}

export async function saveEndpoint(botId: string, url: string, routineKey: string) {
  if (!isAllowedUrl(url)) return { error: "url_not_allowed" as const };
  if (!/^[\x21-\x7e]+$/.test(routineKey)) return { error: "invalid_key" as const };

  const signingSecret = `whsec_${randomBytes(32).toString("base64")}`;
  const { error } = await adminClient()
    .from("webhook_endpoints")
    .upsert({
      bot_id: botId,
      url: new URL(url).href,
      routine_key_sealed: seal(routineKey, `${botId}:routine_key`),
      signing_secret_sealed: seal(signingSecret, `${botId}:signing_secret`),
      updated_at: new Date().toISOString(),
    });
  if (error) throw new Error(`Saving the webhook endpoint failed: ${error.code}`);

  return { signingSecret };
}

export async function removeEndpoint(botId: string) {
  const { error } = await adminClient().from("webhook_endpoints").delete().eq("bot_id", botId);
  if (error) throw new Error(`Removing the webhook endpoint failed: ${error.code}`);
}

export async function listEndpoints() {
  const { data, error } = await adminClient().from("webhook_endpoints").select("bot_id, url");
  if (error) throw new Error(`Loading the webhook endpoints failed: ${error.code}`);
  return data;
}
