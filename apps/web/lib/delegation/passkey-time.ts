import "server-only";
import { claimsOf } from "@/lib/claims";
import { cookieJar } from "@/lib/cookie-jar";

export async function passkeyTime(): Promise<Date | null> {
  const claims = await claimsOf(await cookieJar());
  return claims?.method === "passkey" ? new Date(claims.at * 1000) : null;
}
