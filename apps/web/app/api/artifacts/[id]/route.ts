import { answer } from "@/lib/http";
import { connection } from "@/lib/router/server";
import { requireAccess } from "@/lib/session";
import { adminClient } from "@/lib/supabase/admin";

// A picture keeps this address while the links to where it is stored expire, so a page that updates never loads it twice.
export async function GET(_: Request, { params }: RouteContext<"/api/artifacts/[id]">) {
  const owner = await requireAccess("passkey");
  const { data, error } = await adminClient()
    .from("artifacts")
    .select("id, thread_id, name, type, thread:threads!inner()")
    .eq("id", (await params).id)
    .eq("thread.owner_id", owner.id)
    .maybeSingle<{ id: string; thread_id: string; name: string; type: string }>();
  // 22P02: that is not an id.
  if (error && error.code !== "22P02") throw new Error(`Loading the artifact failed: ${error.code}`);
  const store = connection()?.artifacts;
  if (!data || !store) return answer({ code: "not_found" }, 404);
  return new Response(null, {
    status: 302,
    headers: { Location: await store.artifactUrl(data.thread_id, data), "Cache-Control": "private, max-age=240" },
  });
}
