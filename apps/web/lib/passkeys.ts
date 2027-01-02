import { POOL } from "./cognito/switch";
import { beginNewPasskey, beginPasskey, finishNewPasskey, finishPasskey } from "./cognito/actions";
import { NOT_ANSWERING, passkeyError, UNKNOWN_PASSKEY } from "./passkey-error";

// It waits until somebody uses it.
const tools = () => import("@simplewebauthn/browser");

const SIGNED_OUT = "You were signed out. Get a new code by email at the sign-in.";

// Whoever has no session any more is led away from the page that they still see.
function leave() {
  location.replace("/sign-in");
  return SIGNED_OUT;
}

async function failure() {
  const page = await fetch(location.href, { redirect: "manual" }).catch(() => null);
  return page?.type === "opaqueredirect" ? leave() : NOT_ANSWERING;
}

// Both give what to tell the person when it did not work.
async function told(work: () => Promise<string | null>) {
  try {
    return await work();
  } catch (error) {
    // The prompt of the browser names what went wrong. Anything else is a question that was not answered.
    return error instanceof Error && "code" in error ? passkeyError(error as Error & { code: string }) : failure();
  }
}

async function withSupabase(method: "signInWithPasskey" | "registerPasskey") {
  const { browserAuth } = await import("./supabase/browser");
  const { error } = await browserAuth()[method]();
  return error ? passkeyError(error) : null;
}

// Without an address it asks the person who is signed in.
export function signInWithPasskey(email: string | null = null) {
  if (!POOL) return told(() => withSupabase("signInWithPasskey"));
  return told(async () => {
    const [{ startAuthentication }, { session, options }] = await Promise.all([tools(), beginPasskey(email)]);
    const credential = await startAuthentication({ optionsJSON: options });
    return (await finishPasskey(email, session, credential)) ? null : UNKNOWN_PASSKEY;
  });
}

export function addPasskey() {
  if (!POOL) return told(() => withSupabase("registerPasskey"));
  return told(async () => {
    const [{ startRegistration }, options] = await Promise.all([tools(), beginNewPasskey()]);
    if (!options) return leave();
    const credential = await startRegistration({ optionsJSON: options });
    return (await finishNewPasskey(credential)) ? null : "anvil could not save that passkey. Try again.";
  });
}
