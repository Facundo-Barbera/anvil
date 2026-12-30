import { answer } from "@/lib/http";
import { requireAccess } from "@/lib/session";
import { lookAt } from "@/lib/threads/parts";

const wholeNumber = (text: string | null) => (text !== null && /^\d{1,9}$/.test(text) ? Number(text) : null);

export async function GET(request: Request, { params }: RouteContext<"/api/threads/[id]/live">) {
  const { id: ownerId } = await requireAccess("passkey");
  const { searchParams } = new URL(request.url);
  const from = wholeNumber(searchParams.get("from"));
  const stateVersion = wholeNumber(searchParams.get("version") ?? "0");
  if (from === null || stateVersion === null) return answer({ code: "invalid_input" }, 400);
  const { id } = await params;
  let found = await lookAt(ownerId, id, { stateVersion, from });
  // A page that was open before a release does not say which turn it shows.
  if (found && !searchParams.has("version")) found = await lookAt(ownerId, id, { stateVersion: found.version, from });
  return found ? answer(found) : answer({ code: "not_found" }, 404);
}
