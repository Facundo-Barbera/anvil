import { loadView } from "@/app/(app)/threads/[id]/load";
import { answer } from "@/lib/http";
import { requireAccess } from "@/lib/session";

// No maxDuration here: Vercel would put this into another function than the list of threads, which every open page keeps warm.

export async function GET(_: Request, { params }: RouteContext<"/api/threads/[id]">) {
  const view = await loadView(await requireAccess("passkey"), (await params).id);
  return view ? answer(view) : answer({ code: "not_found" }, 404);
}
