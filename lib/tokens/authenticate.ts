import "server-only";
import { createClient } from "@supabase/supabase-js";
import { supabaseConfig } from "../supabase/config";
import { hashToken, readBearer } from "./token";

export type AuthenticatedClient = { clientId: string; ownerId: string };

export async function authenticateClient(
  authorization: string | null,
): Promise<AuthenticatedClient | null> {
  const token = readBearer(authorization);
  if (!token) return null;

  const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("Supabase secret key is missing");

  const admin = createClient(supabaseConfig().url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin
    .rpc("authenticate_client_token", { presented_hash: hashToken(token) })
    .maybeSingle<{ client_id: string; owner_id: string }>();
  if (error) throw new Error(`Token check failed: ${error.code}`);

  return data && { clientId: data.client_id, ownerId: data.owner_id };
}
