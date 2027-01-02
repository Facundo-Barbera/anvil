import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { GitHubUser } from "@anvil/protocol";
import { gitHubClient } from "@anvil/server/github/client";
import { ORIGIN } from "@anvil/server/mcp/links";
import { addPerson, keepLogin, personOnGitHub } from "@anvil/server/people";
import { connection } from "@anvil/server/router/server";
import { makeUser, startServerSession } from "@/lib/cognito/sign-in";

const CALLBACK = `${ORIGIN}/api/github/callback`;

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
  const known = await personOnGitHub(id);
  if (known && !known.email) throw new Error("Loading the person failed: no address");
  const email = known?.email ?? `${id}@github.anvil.bixku.dev`;
  const userId = known?.user_id ?? (await makeUser(email));
  if (!known) {
    await addPerson({ userId, gitHubId: id, login, email });
  }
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
  await keepLogin(userId, user.login);
  await startServerSession(email);
  return true;
}
