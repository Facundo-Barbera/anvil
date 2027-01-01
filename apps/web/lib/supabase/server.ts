import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { supabaseConfig } from "@anvil/server/supabase/config";
import { supabaseFetch } from "@anvil/server/supabase/fetch";

export async function serverClient() {
  const store = await cookies();
  const { url, key } = supabaseConfig();

  return createServerClient(url, key, {
    global: { fetch: supabaseFetch },
    cookies: {
      getAll: () => store.getAll(),
      setAll(items) {
        try {
          items.forEach(({ name, value, options }) => store.set(name, value, options));
        } catch {
          return;
        }
      },
    },
  });
}
