import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { CreateSecretCommand, GetSecretValueCommand, PutSecretValueCommand, ResourceNotFoundException, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { gitHubUserSecret, isUnavailable, RepositoryError, type GitHubUser } from "@anvil/protocol";

// Without an end when the App does not let tokens expire.
type Tokens = { access: string; expiresAt: number | null; refresh: string | null };

type OAuthReply = { access_token?: string; expires_in?: number; refresh_token?: string; error?: string };

export type OAuthApp = { clientId: string; clientSecret: string };

// The check of every 15 minutes finds a token in this time, so it is renewed before it ends.
const RENEW_BEFORE_MS = 20 * 60_000;

const secrets = new SecretsManagerClient();
const held = new Map<string, Tokens>();

const signInAgain = () => new RepositoryError("sign_in_again", "GitHub needs a new sign-in: sign out of anvil and continue with GitHub");

const isFresh = ({ expiresAt }: Tokens) => expiresAt === null || expiresAt - Date.now() > RENEW_BEFORE_MS;

async function load(person: string): Promise<Tokens> {
  try {
    const { SecretString } = await secrets.send(new GetSecretValueCommand({ SecretId: gitHubUserSecret(person) }));
    const tokens = JSON.parse(SecretString ?? "null") as Tokens | null;
    if (!tokens) throw signInAgain();
    held.set(person, tokens);
    return tokens;
  } catch (error) {
    if (error instanceof ResourceNotFoundException) throw signInAgain();
    throw error;
  }
}

async function save(person: string, tokens: Tokens) {
  const name = gitHubUserSecret(person);
  const SecretString = JSON.stringify(tokens);
  await secrets.send(new PutSecretValueCommand({ SecretId: name, SecretString })).catch((error) => {
    if (!(error instanceof ResourceNotFoundException)) throw error;
    return secrets.send(new CreateSecretCommand({ Name: name, SecretString, Description: "The tokens of a person on GitHub. Only the publisher reads them" }));
  });
  held.set(person, tokens);
}

export function userTokens(privateKey: string, oauthApp: () => Promise<OAuthApp | null>) {
  const key = Buffer.from(hkdfSync("sha256", privateKey, "", "anvil user tokens", 32));

  async function grant(wanted: Record<string, string>): Promise<Tokens> {
    const app = await oauthApp();
    if (!app) throw new RepositoryError("access_not_allowed", "Sign-in with GitHub is off");
    const response = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: app.clientId, client_secret: app.clientSecret, ...wanted }),
      signal: AbortSignal.timeout(20_000),
    });
    if (isUnavailable(response)) throw new RepositoryError("unavailable", `GitHub answered ${response.status} to a sign-in`);
    const reply = (await response.json()) as OAuthReply;
    if (reply.error === "bad_refresh_token" || reply.error === "bad_verification_code") throw signInAgain();
    if (!reply.access_token) throw new RepositoryError("internal", `GitHub gave no user token: ${reply.error ?? response.status}`);
    return {
      access: reply.access_token,
      expiresAt: reply.expires_in ? Date.now() + reply.expires_in * 1000 : null,
      refresh: reply.refresh_token ?? null,
    };
  }

  return {
    // Whose code this is. The person may be new, so the website first finds or makes them, and gives the sealed tokens
    // back with their id. It cannot open them.
    async exchange(input: { code: string; verifier: string; redirectUri: string }, whoIs: (token: string) => Promise<GitHubUser>) {
      const tokens = await grant({ code: input.code, code_verifier: input.verifier, redirect_uri: input.redirectUri });
      const { id, login } = await whoIs(tokens.access);
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const text = Buffer.concat([cipher.update(JSON.stringify(tokens), "utf8"), cipher.final()]);
      return { id, login, sealed: Buffer.concat([iv, cipher.getAuthTag(), text]).toString("base64url") };
    },

    async keep(person: string, sealed: string) {
      const bytes = Buffer.from(sealed, "base64url");
      const opener = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12), { authTagLength: 16 }).setAuthTag(bytes.subarray(12, 28));
      await save(person, JSON.parse(Buffer.concat([opener.update(bytes.subarray(28)), opener.final()]).toString("utf8")));
    },

    // A refresh token works once, so whoever calls this holds the lease of the person in the database.
    async renew(person: string) {
      const tokens = await load(person);
      if (isFresh(tokens)) return;
      if (!tokens.refresh) throw signInAgain();
      await save(person, await grant({ grant_type: "refresh_token", refresh_token: tokens.refresh }));
    },

    // Another copy of this function may have renewed the token that this one still holds.
    async use<T extends { status: number }>(person: string, ask: (token: string) => Promise<T>): Promise<T> {
      const before = held.get(person);
      const tokens = before && isFresh(before) ? before : await load(person);
      if (!isFresh(tokens)) throw new RepositoryError("token_expired", "The GitHub token of this person has to be renewed");
      const answer = await ask(tokens.access);
      if (answer.status !== 401) return answer;
      const now = await load(person);
      const again = now.access === tokens.access ? answer : await ask(now.access);
      if (again.status === 401) throw signInAgain();
      return again;
    },
  };
}

export type UserTokens = ReturnType<typeof userTokens>;
