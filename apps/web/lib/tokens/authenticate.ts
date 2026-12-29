import "server-only";
import { bearer } from "../http";
import { adminClient } from "../supabase/admin";
import { hashToken, isToken } from "./token";

export type BotIdentity = { id: string; ownerId: string };

export async function authenticateBot(headers: Headers): Promise<BotIdentity | null> {
  const token = bearer(headers);
  if (!isToken(token)) return null;

  const { data, error } = await adminClient()
    .rpc("authenticate_client_token", { presented_hash: hashToken(token) })
    .maybeSingle<{ client_id: string; owner_id: string }>();
  if (error) throw new Error(`Token check failed: ${error.code}`);

  return data && { id: data.client_id, ownerId: data.owner_id };
}
