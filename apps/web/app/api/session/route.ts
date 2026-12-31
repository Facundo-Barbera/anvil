import { answer } from "@/lib/http";
import { requireAccess } from "@/lib/session";

// Renews the session of an open page when it is about to end, or says that it ended. Pages ask the database for the rest.
export async function GET() {
  await requireAccess("passkey");
  return answer({ ok: true });
}
