import { serverPages } from "@anvil/protocol";
import { z } from "zod";
import { ORIGIN } from "@/lib/mcp/links";
import { connection } from "@/lib/router/server";
import { requireAccess } from "@/lib/session";

// Lets the owner of a dev server in, with a ticket that works once. The dev server sends whoever has none here.
export async function GET(request: Request) {
  const { id } = await requireAccess("passkey");
  const { searchParams } = new URL(request.url);
  const project = z.uuid().safeParse(searchParams.get("project"));
  const place = project.success ? await connection()?.servers.open(id, project.data, searchParams.get("to") ?? "/") : null;
  return new Response(null, {
    status: 303,
    headers: { Location: place ?? `${ORIGIN}${serverPages.settings}`, "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
  });
}
