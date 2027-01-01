import { timingSafeEqual } from "node:crypto";
import { e2e } from "@anvil/server/test-people";
import { answer, bearer } from "@anvil/server/http";
import { connection } from "@anvil/server/router/server";
import { startSession } from "@/lib/start-session";
import { adminClient } from "@anvil/server/supabase/admin";
import { hashToken } from "@anvil/server/tokens/token";

async function signIn(email: string) {
  const ownerId = await startSession(email);
  const project = await adminClient()
    .from("projects")
    .upsert(
      { owner_id: ownerId, name: "anvil", repository: e2e.repository },
      { onConflict: "owner_id,name", ignoreDuplicates: true },
    );
  if (project.error) throw new Error(`Registering the project failed: ${project.error.code}`);
}

// With the e2e token, or with the ticket that a thread on anvil itself has while it works. ?person=2 is the second test
// person, who sees nothing of the first.
export async function POST(request: Request) {
  try {
    const connected = connection();
    const expected = await connected?.e2eTokenHash();
    if (!connected || !expected) return answer({ code: "not_found" }, 404);
    const presented = bearer(request.headers);
    const isToken = timingSafeEqual(Buffer.from(hashToken(presented)), Buffer.from(expected));
    if (!isToken && !(await connected.router.testTicketOf("test-session", presented))) return answer({ code: "unauthorized" }, 401);
    const email = e2e.emails[Number(new URL(request.url).searchParams.get("person") ?? 1) - 1];
    if (!email) return answer({ code: "not_found" }, 404);
    await signIn(email);
    return answer({ ok: true });
  } catch (error) {
    console.error("The e2e sign-in failed", error instanceof Error ? error.message : "unknown");
    return answer({ code: "internal" }, 500);
  }
}
