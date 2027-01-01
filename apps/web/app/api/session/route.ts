import { answer, isOwnPage } from "@anvil/server/http";
import { endSession } from "@/lib/cognito/session";
import { POOL } from "@/lib/cognito/switch";
import { cookieJar } from "@/lib/cookie-jar";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";

// Renews the session of an open page when it is about to end, or says that it ended. Pages ask the database for the rest.
export async function GET() {
  await requireAccess("passkey");
  return answer({ ok: true });
}

// Signs out. The browser forgets everything it kept of anvil too: files, drafts, the service worker and its switch.
export async function DELETE(request: Request) {
  if (!isOwnPage(request)) return answer({ code: "forbidden" }, 403);
  const error = POOL
    ? await cookieJar().then(endSession).catch((failure: Error) => failure)
    : (await (await serverClient()).auth.signOut({ scope: "local" })).error;
  if (error) {
    console.error("The sign-out failed", error.name);
    return answer({ code: "internal" }, 500);
  }
  return answer({ ok: true }, 200, { "Clear-Site-Data": '"cache", "storage"' });
}
