"use server";

import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";
import { cookieJar } from "@/lib/cookie-jar";
import { claimsOf } from "@/lib/claims";
import { requireAccess } from "@/lib/session";
import { isRefusal } from "./pool";
import { askNewPasskey, askPasskey, checkPasskey, keepNewPasskey } from "./sign-in";

// Without an address it is the person of the session, who confirms something or tries a new passkey.
async function personAsked(email: string | null) {
  const name = email === null ? (await claimsOf(await cookieJar()))?.sub : String(email).trim();
  if (!name) throw new Error("Nobody to ask for a passkey");
  return name;
}

export const beginPasskey = async (email: string | null) => askPasskey(await personAsked(email));

// False when Cognito does not take it.
export const finishPasskey = async (email: string | null, session: string, credential: AuthenticationResponseJSON) =>
  checkPasskey(await personAsked(email), String(session), credential);

// Null when the session ended meanwhile, which only Cognito knows.
export async function beginNewPasskey() {
  const { email } = await requireAccess("code", "passkey");
  try {
    return await askNewPasskey(email);
  } catch (error) {
    if (isRefusal(error)) return null;
    throw error;
  }
}

export async function finishNewPasskey(credential: RegistrationResponseJSON) {
  const { id } = await requireAccess("code", "passkey");
  try {
    await keepNewPasskey(id, credential);
    return true;
  } catch (error) {
    if (isRefusal(error)) return false;
    throw error;
  }
}
