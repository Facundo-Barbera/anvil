import { createBrowserClient } from "@supabase/ssr";
import { supabaseConfig } from "./config";

// Only for what is asked of the sign-in service. The time a person takes with the passkey does not count.
const ANSWERS_WITHIN_MS = 10_000;

const inTime: typeof fetch = async (input, init) => {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), ANSWERS_WITHIN_MS);
  try {
    const response = await fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, late.signal]) : late.signal });
    // The answer is small, and it can also get lost after it began.
    return new Response([204, 304].includes(response.status) ? null : await response.arrayBuffer(), response);
  } finally {
    clearTimeout(timer);
  }
};

export function browserClient() {
  const { url, key } = supabaseConfig();
  return createBrowserClient(url, key, { global: { fetch: inTime } });
}
