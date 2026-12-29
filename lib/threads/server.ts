import "server-only";
import { createClient } from "@supabase/supabase-js";
import { supabaseConfig } from "../supabase/config";
import { createThreadCore } from "./core";

export function threadCore() {
  const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("Supabase secret key is missing");

  return createThreadCore(
    createClient(supabaseConfig().url, secret, {
      auth: { persistSession: false, autoRefreshToken: false },
    }),
  );
}
