import {
  combineChunks,
  createChunks,
  DEFAULT_COOKIE_OPTIONS,
  isChunkLike,
  parseCookieHeader,
  serializeCookieHeader,
  stringFromBase64URL,
  stringToBase64URL,
} from "@supabase/ssr";
import { AuthClient } from "@supabase/supabase-js";
import { supabaseConfig } from "@anvil/server/supabase/config";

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

// The session is in the cookies that the server reads and writes with @supabase/ssr, in the same form.
const ENCODED = "base64-";
const cookies = () => parseCookieHeader(document.cookie);

function write(name: string, value: string, options = {}) {
  document.cookie = serializeCookieHeader(name, value, { ...DEFAULT_COOKIE_OPTIONS, ...options });
}

function forget(key: string, except: string[] = []) {
  for (const { name } of cookies()) if (isChunkLike(name, key) && !except.includes(name)) write(name, "", { maxAge: 0 });
}

const storage = {
  async getItem(key: string) {
    const kept = cookies();
    const value = await combineChunks(key, (chunk) => kept.find(({ name }) => name === chunk)?.value);
    if (!value?.startsWith(ENCODED)) return value;
    try {
      return stringFromBase64URL(value.slice(ENCODED.length));
    } catch {
      // Parts of two sessions. It counts as none.
      return null;
    }
  },
  async setItem(key: string, value: string) {
    const chunks = createChunks(key, ENCODED + stringToBase64URL(value));
    forget(key, chunks.map(({ name }) => name));
    for (const chunk of chunks) write(chunk.name, chunk.value);
  },
  async removeItem(key: string) {
    forget(key);
  },
};

let client: InstanceType<typeof AuthClient> | undefined;

// Signing in is all the browser asks of Supabase, so it gets only that part. The whole client has 40 KB more, for the
// database, files and channels.
export function browserAuth() {
  const { url, key } = supabaseConfig();
  return (client ??= new AuthClient({
    url: new URL("/auth/v1", url).href,
    headers: { Authorization: `Bearer ${key}`, apikey: key },
    storageKey: `sb-${new URL(url).hostname.split(".")[0]}-auth-token`,
    storage,
    flowType: "pkce",
    fetch: inTime,
  }));
}
