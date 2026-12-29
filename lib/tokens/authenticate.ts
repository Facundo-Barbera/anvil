import "server-only";
import { adminClient } from "../supabase/admin";
import { hashToken, readBearer } from "./token";

export type AuthenticatedClient = { clientId: string; ownerId: string };

export async function authenticateClient(
  authorization: string | null,
): Promise<AuthenticatedClient | null> {
  const token = readBearer(authorization);
  if (!token) return null;

  const { data, error } = await adminClient()
    .rpc("authenticate_client_token", { presented_hash: hashToken(token) })
    .maybeSingle<{ client_id: string; owner_id: string }>();
  if (error) throw new Error(`Token check failed: ${error.code}`);

  return data && { clientId: data.client_id, ownerId: data.owner_id };
}
