import { timingSafeEqual } from "node:crypto";
import { e2e } from "@/lib/access";
import { answer, bearer } from "@/lib/http";
import { connection } from "@/lib/router/server";
import { adminClient } from "@/lib/supabase/admin";
import { serverClient } from "@/lib/supabase/server";
import { hashToken } from "@/lib/tokens/token";

const OUTDONE = "otp_expired";
const TRIES = 20;

// A user has one link at a time, and a new one ends the one before. Sign-ins at the same moment take each other's
// link that way, so one that lost its link asks for another. Each round at least the last one asked for works.
async function startSession(email: string) {
  const admin = adminClient();
  for (let tried = 1; ; tried += 1) {
    // No email is sent.
    const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (error) throw new Error(`Preparing the session failed: ${error.code}`);
    const session = await (await serverClient()).auth.verifyOtp({ token_hash: data.properties.hashed_token, type: "email" });
    if (!session.error) return data.user.id;
    if (session.error.code !== OUTDONE || tried === TRIES) throw new Error(`Starting the session failed: ${session.error.code}`);
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 100 * tried));
  }
}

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

// ?person=2 is the second test person, who sees nothing of the first.
export async function POST(request: Request) {
  try {
    const expected = await connection()?.e2eTokenHash();
    if (!expected) return answer({ code: "not_found" }, 404);
    const presented = hashToken(bearer(request.headers));
    if (!timingSafeEqual(Buffer.from(presented), Buffer.from(expected))) return answer({ code: "unauthorized" }, 401);
    const email = e2e.emails[Number(new URL(request.url).searchParams.get("person") ?? 1) - 1];
    if (!email) return answer({ code: "not_found" }, 404);
    await signIn(email);
    return answer({ ok: true });
  } catch (error) {
    console.error("The e2e sign-in failed", error instanceof Error ? error.message : "unknown");
    return answer({ code: "internal" }, 500);
  }
}
