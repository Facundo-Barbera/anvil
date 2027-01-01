import "server-only";
import { claimsOf } from "@/lib/claims";
import { cookieJar } from "@/lib/cookie-jar";

export async function passkeyTime(): Promise<Date | null> {
  const claims = await claimsOf(await cookieJar());
  const times = (claims?.amr ?? []).flatMap((entry) =>
    typeof entry !== "string" && entry.method === "passkey" ? [entry.timestamp] : [],
  );
  return times.length > 0 ? new Date(Math.max(...times) * 1000) : null;
}
