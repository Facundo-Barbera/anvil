import { timingSafeEqual } from "node:crypto";
import { e2e } from "@/lib/access";
import { answer, bearer } from "@/lib/http";
import { connection } from "@/lib/router/server";
import { adminClient } from "@/lib/supabase/admin";
import { serverClient } from "@/lib/supabase/server";
import { hashToken } from "@/lib/tokens/token";

async function signIn() {
  const admin = adminClient();
  // Creates the user the first time. No email is sent.
  const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email: e2e.email });
  if (error) throw new Error(`Preparing the session failed: ${error.code}`);

  const project = await admin
    .from("projects")
    .upsert(
      { owner_id: data.user.id, name: "anvil", repository: e2e.repository },
      { onConflict: "owner_id,name", ignoreDuplicates: true },
    );
  if (project.error) throw new Error(`Registering the project failed: ${project.error.code}`);

  const session = await (await serverClient()).auth.verifyOtp({
    token_hash: data.properties.hashed_token,
    type: "email",
  });
  if (session.error) throw new Error(`Starting the session failed: ${session.error.code}`);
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
