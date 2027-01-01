import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseConfig } from "./config";
import { supabaseFetch } from "./fetch";

let made: { secret: string; client: SupabaseClient } | undefined;

// It keeps nothing about who asks, so one serves everybody. Preparing one costs more than a question to the database.
export function adminClient() {
  const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("Supabase secret key is missing");

  if (made?.secret !== secret) {
    const client = createClient(supabaseConfig().url, secret, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: supabaseFetch },
    });
    made = { secret, client };
  }
  return made.client;
}
