import "server-only";
import { createClient } from "@supabase/supabase-js";
import { supabaseConfig } from "@anvil/server/supabase/config";

// Also false for an address that nobody has here.
export async function claimAttempt(kind: "send" | "verify", email: string): Promise<boolean> {
  const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("Supabase secret key is missing");

  const admin = createClient(supabaseConfig().url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin.rpc("claim_sign_in_attempt", { attempt_kind: kind, p_email: email });
  if (error) throw new Error(`Attempt limit check failed: ${error.code}`);

  return data === true;
}
