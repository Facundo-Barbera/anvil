import "server-only";
import { serverClient } from "@/lib/supabase/server";

export async function passkeyTime(): Promise<Date | null> {
  const { data } = await (await serverClient()).auth.getClaims();
  const times = (data?.claims.amr ?? []).flatMap((entry) =>
    typeof entry !== "string" && entry.method === "passkey" ? [entry.timestamp] : [],
  );
  return times.length > 0 ? new Date(Math.max(...times) * 1000) : null;
}
