import { answer, isOwnPage } from "@anvil/server/http";
import { endSession } from "@/lib/cognito/session";
import { cookieJar } from "@/lib/cookie-jar";
import { requireAccess } from "@/lib/session";

// Says whether a session is still good, and renews one that is about to end.
export async function GET() {
  await requireAccess("passkey");
  return answer({ ok: true });
}

// Signs out. The browser forgets everything it kept of anvil too: files, drafts, the service worker and its switch.
export async function DELETE(request: Request) {
  if (!isOwnPage(request)) return answer({ code: "forbidden" }, 403);
  try {
    await endSession(await cookieJar());
  } catch (error) {
    console.error("The sign-out failed", error instanceof Error ? error.name : "unknown");
    return answer({ code: "internal" }, 500);
  }
  return answer({ ok: true }, 200, { "Clear-Site-Data": '"cache", "storage"' });
}
