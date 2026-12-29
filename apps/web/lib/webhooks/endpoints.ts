import "server-only";
import { adminClient } from "../supabase/admin";

export function isAllowedUrl(value: string) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  const hosts = (process.env.ANVIL_WEBHOOK_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);

  return url.protocol === "https:" && !url.username && !url.password && hosts.includes(url.host);
}

export async function listEndpoints() {
  const { data, error } = await adminClient().from("webhook_endpoints").select("bot_id, url");
  if (error) throw new Error(`Loading the webhook endpoints failed: ${error.code}`);
  return data;
}
