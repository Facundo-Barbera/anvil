import "server-only";
import { createServerClient } from "@supabase/ssr";
import { supabaseConfig } from "@anvil/server/supabase/config";
import { supabaseFetch } from "@anvil/server/supabase/fetch";
import { cookieJar, type CookieJar } from "../cookie-jar";

export function clientWith(jar: CookieJar) {
  const { url, key } = supabaseConfig();
  return createServerClient(url, key, { global: { fetch: supabaseFetch }, cookies: jar });
}

export const serverClient = async () => clientWith(await cookieJar());
