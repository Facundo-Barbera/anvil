import "server-only";
import {
  InitiateAuthCommand,
  RevokeTokenCommand,
  type AuthenticationResultType,
} from "@aws-sdk/client-cognito-identity-provider";
import type { SignInMethod } from "@anvil/protocol";
import { once } from "@anvil/server/once";
import type { CookieJar } from "../cookie-jar";
import { clientById, cognito, isRefusal, proof } from "./pool";
import { EMAIL_COOKIE, POOL, RENEWAL_COOKIE } from "./names";

const ACCESS = "__Host-anvil-access";

const LASTS_S = 7 * 24 * 60 * 60;
const REMEMBERED_S = 365 * 24 * 60 * 60;
// Before its end, so that no token ends on the way.
export const RENEWED_MS = 2 * 60_000;

const safe = { path: "/", secure: true, sameSite: "lax" } as const;

type Token = { origin_jti: string; username: string; client_id: string; auth_time: number; exp: number };

// What a token says, before anything checked it.
function read(token: string): Token | null {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as Token;
  } catch {
    return null;
  }
}

const valueOf = (jar: CookieJar, wanted: string) => jar.getAll().find(({ name }) => name === wanted)?.value ?? "";

// A token is good for up to an hour, also after its session was signed out. Somebody can still have it then, such as an app that
// copied the cookies of the browser. What was signed out since this server began is known here, and only Cognito knows the rest.
// Next loads this file once for the proxy, once for pages and once for routes, and all of them need the same list.
const shared = globalThis as typeof globalThis & { anvilEndedSessions?: Set<string> };
const ended = (shared.anvilEndedSessions ??= new Set());

export function accessIn(jar: CookieJar) {
  const token = valueOf(jar, ACCESS);
  return ended.has(read(token)?.origin_jti ?? "") ? "" : token;
}

export const endOf = (token: string) => (read(token)?.exp ?? 0) * 1000;

export function keepSession(jar: CookieJar, { AccessToken, RefreshToken }: AuthenticationResultType) {
  if (!AccessToken) throw new Error("Cognito gave no session");
  const options = { ...safe, httpOnly: true, maxAge: LASTS_S };
  jar.setAll([
    { name: ACCESS, value: AccessToken, options },
    // A renewed session goes on with the one that it has.
    ...(RefreshToken ? [{ name: RENEWAL_COOKIE, value: RefreshToken, options }] : []),
  ]);
}

export const rememberEmail = (jar: CookieJar, email: string) =>
  jar.setAll([{ name: EMAIL_COOKIE, value: email, options: { ...safe, maxAge: REMEMBERED_S } }]);

const verifier = once(async () => {
  const { CognitoJwtVerifier } = await import("aws-jwt-verify");
  return CognitoJwtVerifier.create({ userPoolId: POOL!, tokenUse: "access", clientId: null });
});

// What these say is about the keys of Cognito, and nothing about the token.
const NOT_ABOUT_IT = ["FetchError", "NonRetryableFetchError", "JwksValidationError", "JwkValidationError", "WaitPeriodNotYetEndedJwkError"];

async function check(token: string): Promise<{ id: string; method: SignInMethod; at: number } | undefined> {
  const { JwtBaseError } = await import("aws-jwt-verify/error");
  try {
    const { username, client_id: client, auth_time: at } = await (await verifier()).verify(token);
    const method = (await clientById(client))?.method;
    return method && { id: username, method, at };
  } catch (error) {
    if (error instanceof JwtBaseError && !NOT_ABOUT_IT.includes(error.constructor.name)) return undefined;
    throw error;
  }
}

// Cognito checks that the renewal is of this client and user, and the new token is checked like any other.
async function renew(jar: CookieJar) {
  const earlier = read(accessIn(jar));
  const token = valueOf(jar, RENEWAL_COOKIE);
  const client = earlier && token ? await clientById(earlier.client_id) : undefined;
  if (!earlier || !client) return "";
  try {
    const { AuthenticationResult = {} } = await cognito.send(
      new InitiateAuthCommand({
        AuthFlow: "REFRESH_TOKEN_AUTH",
        ClientId: client.id,
        AuthParameters: { REFRESH_TOKEN: token, SECRET_HASH: proof(client, earlier.username) },
      }),
    );
    keepSession(jar, AuthenticationResult);
    return AuthenticationResult.AccessToken ?? "";
  } catch (error) {
    if (isRefusal(error)) return "";
    throw error;
  }
}

// Whose session it is, and how and when it began. Nothing for what is no session. Throws when nobody can say.
export async function openedBy(jar: CookieJar) {
  const token = accessIn(jar);
  if (!token) return undefined;
  const good = endOf(token) - RENEWED_MS > Date.now() ? token : await renew(jar);
  return good ? check(good) : undefined;
}

export async function endSession(jar: CookieJar) {
  const session = read(accessIn(jar));
  const client = await clientById(session?.client_id ?? "");
  const token = valueOf(jar, RENEWAL_COOKIE);
  if (client && token) {
    await cognito.send(new RevokeTokenCommand({ ClientId: client.id, ClientSecret: client.secret, Token: token })).catch((error: unknown) => {
      if (!isRefusal(error)) throw error;
    });
  }
  if (session) ended.add(session.origin_jti);
  jar.setAll([ACCESS, RENEWAL_COOKIE].map((name) => ({ name, value: "", options: { ...safe, httpOnly: true, maxAge: 0 } })));
}
