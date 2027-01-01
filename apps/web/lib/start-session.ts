import "server-only";
import { adminClient } from "@anvil/server/supabase/admin";
import { serverClient } from "@/lib/supabase/server";

const OUTDONE = "otp_expired";
const TRIES = 20;

// A sign-in link of the user with this address, who is made the first time. No email is sent.
export async function signInLink(email: string) {
  const { data, error } = await adminClient().auth.admin.generateLink({ type: "magiclink", email });
  if (error) throw new Error(`Preparing the session failed: ${error.code}`);
  return { userId: data.user.id, hash: data.properties.hashed_token };
}

// A user has one link at a time, and a new one ends the one before. Sign-ins at the same moment take each other's
// link that way, so one that lost its link asks for another. Each round at least the last one asked for works.
export async function startSession(email: string) {
  for (let tried = 1; ; tried += 1) {
    const { userId, hash } = await signInLink(email);
    const session = await (await serverClient()).auth.verifyOtp({ token_hash: hash, type: "email" });
    if (!session.error) return userId;
    if (session.error.code !== OUTDONE || tried === TRIES) throw new Error(`Starting the session failed: ${session.error.code}`);
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 100 * tried));
  }
}
