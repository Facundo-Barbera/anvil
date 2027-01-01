import { serverPages } from "@anvil/protocol";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { ORIGIN } from "@anvil/server/mcp/links";
import { connection } from "@anvil/server/router/server";
import { notAnswering } from "@/lib/not-answering";
import { requireAccess } from "@/lib/session";

async function letIn(request: Request) {
  const { id } = await requireAccess("passkey");
  const { searchParams } = new URL(request.url);
  const project = z.uuid().safeParse(searchParams.get("project"));
  const place = project.success ? await connection()?.servers.open(id, project.data, searchParams.get("to") ?? "/") : null;
  return new Response(null, {
    status: 303,
    headers: { Location: place ?? `${ORIGIN}${serverPages.settings}`, "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
  });
}

// Lets the owner of a dev server in, with a ticket that works once. The dev server sends whoever has none here. It is the
// browser of a person that asks, so a failure is a page too.
export async function GET(request: Request) {
  try {
    return await letIn(request);
  } catch (error) {
    unstable_rethrow(error);
    console.error("Opening a dev server failed", error instanceof Error ? error.message : "unknown");
    return notAnswering();
  }
}
