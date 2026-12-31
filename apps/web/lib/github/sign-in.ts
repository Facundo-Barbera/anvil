import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { GitHubUser } from "@anvil/protocol";
import { ORIGIN } from "@/lib/mcp/links";
import { connection } from "@/lib/router/server";
import { signInLink, startSession } from "@/lib/start-session";
import { adminClient } from "@/lib/supabase/admin";

const CALLBACK = `${ORIGIN}/api/github/callback`;
const ASK_AGAIN_MS = 60_000;

let client: { until: number; id: Promise<string | null> } | undefined;

// Null while the client secret is not in AWS, or when AWS does not answer. The page of sign-in is then as without GitHub.
export function gitHubClient() {
  if (client && client.until > Date.now()) return client.id;
  const id = (async () => (await connection()?.repositories?.signInClient())?.clientId ?? null)().catch((error) => {
    console.error("The sign-in with GitHub could not be looked up", error instanceof Error ? error.message : "unknown");
    return null;
  });
  client = { until: Date.now() + ASK_AGAIN_MS, id };
  return id;
}

// Where the browser goes, and what it keeps until it is back.
export async function beginSignIn() {
  const id = await gitHubClient();
  if (!id) return null;
  const [state, verifier] = [randomBytes(32).toString("base64url"), randomBytes(48).toString("base64url")];
  const query = new URLSearchParams({
    client_id: id,
    redirect_uri: CALLBACK,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  return { url: `https://github.com/login/oauth/authorize?${query}`, kept: `${state}.${verifier}` };
}

const digest = (value: string) => createHash("sha256").update(value).digest();

// People are found only by their number on GitHub. The address of a new one is made from it and gets no email.
async function findOrMake({ id, login }: GitHubUser) {
  const admin = adminClient();
  const found = await admin.from("people").select("user_id").eq("github_id", id).maybeSingle<{ user_id: string }>();
  if (found.error) throw new Error(`Looking for the person failed: ${found.error.code}`);
  let email = `${id}@github.anvil.bixku.dev`;
  let userId = found.data?.user_id;
  if (userId) {
    const known = await admin.auth.admin.getUserById(userId);
    if (known.error || !known.data.user.email) throw new Error(`Loading the person failed: ${known.error?.code ?? "no address"}`);
    email = known.data.user.email;
  } else {
    ({ userId } = await signInLink(email));
    const made = await admin.from("people").upsert({ user_id: userId, github_id: id, github_login: login }, { onConflict: "user_id", ignoreDuplicates: true });
    if (made.error) throw new Error(`Storing the person failed: ${made.error.code}`);
  }
  // Only the server can write this, and it is in every token of the session. See lib/access.ts.
  const marked = await admin.auth.admin.updateUserById(userId, { app_metadata: { github_id: id } });
  if (marked.error) throw new Error(`Marking the person failed: ${marked.error.code}`);
  return { userId, email };
}

export async function finishSignIn({ code, state, kept }: { code: string; state: string; kept: string }) {
  const [expected = "", verifier = ""] = kept.split(".");
  if (!code || !expected || !verifier || !timingSafeEqual(digest(state), digest(expected))) return false;
  const repositories = connection()?.repositories;
  if (!repositories) return false;
  const { sealed, ...user } = await repositories.exchangeCode({ code, verifier, redirectUri: CALLBACK });
  const { userId, email } = await findOrMake(user);
  await repositories.keepTokens(userId, sealed);
  // From here on GitHub says what they reach, and no longer the accounts from before.
  const { error } = await adminClient()
    .from("people")
    .update({ github_login: user.login, legacy_accounts: [], updated_at: new Date().toISOString() })
    .eq("user_id", userId);
  if (error) throw new Error(`Updating the person failed: ${error.code}`);
  await startSession(email);
  return true;
}
