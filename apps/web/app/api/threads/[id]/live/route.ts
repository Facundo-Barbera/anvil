import { answer } from "@/lib/http";
import { requireAccess } from "@/lib/session";
import { threadCore } from "@/lib/threads/server";
import { ThreadError } from "@/lib/threads/core";
import { listParts } from "@/lib/threads/parts";

export async function GET(request: Request, { params }: RouteContext<"/api/threads/[id]/live">) {
  const { id: ownerId } = await requireAccess("passkey");
  const from = Number(new URL(request.url).searchParams.get("from"));
  if (!Number.isSafeInteger(from) || from < 0) return answer({ code: "invalid_input" }, 400);
  try {
    const { id, state_version: version } = await threadCore().get((await params).id, { kind: "owner", id: ownerId });
    const rows = await listParts(id, { stateVersion: version, from });
    return answer({ version, parts: rows.map(({ part }) => part) });
  } catch (error) {
    if (error instanceof ThreadError && error.code === "not_found") return answer({ code: "not_found" }, 404);
    throw error;
  }
}
