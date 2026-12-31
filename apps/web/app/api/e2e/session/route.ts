import { timingSafeEqual } from "node:crypto";
import { e2e } from "@/lib/access";
import { answer, bearer } from "@/lib/http";
import { connection } from "@/lib/router/server";
import { startSession } from "@/lib/start-session";
import { adminClient } from "@/lib/supabase/admin";
import { hashToken } from "@/lib/tokens/token";

async function signIn() {
  const ownerId = await startSession(e2e.email);
  const project = await adminClient()
    .from("projects")
    .upsert(
      { owner_id: ownerId, name: "anvil", repository: e2e.repository },
      { onConflict: "owner_id,name", ignoreDuplicates: true },
    );
  if (project.error) throw new Error(`Registering the project failed: ${project.error.code}`);
}

export async function POST(request: Request) {
  try {
    const expected = await connection()?.e2eTokenHash();
    if (!expected) return answer({ code: "not_found" }, 404);
    const presented = hashToken(bearer(request.headers));
    if (!timingSafeEqual(Buffer.from(presented), Buffer.from(expected))) return answer({ code: "unauthorized" }, 401);
    await signIn();
    return answer({ ok: true });
  } catch (error) {
    console.error("The e2e sign-in failed", error instanceof Error ? error.message : "unknown");
    return answer({ code: "internal" }, 500);
  }
}
