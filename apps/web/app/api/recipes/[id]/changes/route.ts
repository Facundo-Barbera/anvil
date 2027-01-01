import { answer } from "@anvil/server/http";
import { changesOf } from "@/lib/recipes/view";
import { requireAccess } from "@/lib/session";

export async function GET(_: Request, { params }: RouteContext<"/api/recipes/[id]/changes">) {
  const owner = await requireAccess("passkey");
  const changes = await changesOf(owner, (await params).id);
  return changes ? answer(changes) : answer({ code: "not_found" }, 404);
}
