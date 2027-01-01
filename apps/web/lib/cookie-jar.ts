import "server-only";
import { cookies } from "next/headers";

type Options = NonNullable<Parameters<Awaited<ReturnType<typeof cookies>>["set"]>[2]>;

// The cookies of whoever asks, in the form that @supabase/ssr takes too.
export type CookieJar = {
  getAll(): { name: string; value: string }[];
  setAll(items: { name: string; value: string; options: Options }[], headers?: Record<string, string>): void;
};

export async function cookieJar(): Promise<CookieJar> {
  const store = await cookies();
  return {
    getAll: () => store.getAll(),
    setAll(items) {
      try {
        items.forEach(({ name, value, options }) => store.set(name, value, options));
      } catch {
        // A page cannot set any while it is made. proxy.ts already did.
        return;
      }
    },
  };
}
