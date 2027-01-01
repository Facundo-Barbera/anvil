import { wake } from "@anvil/server/later";
import { connection } from "@anvil/server/router/server";

export const maxDuration = 300;

const ACTIONS = ["boot", "next", "storage", "heartbeat", "artifact", "plan", "progress", "finish", "leave", "journal", "history"] as const;

export async function POST(request: Request, { params }: RouteContext<"/api/worker/[action]">) {
  const { action: name } = await params;
  const action = ACTIONS.find((known) => known === name);
  if (!action) return Response.json({ code: "not_found" }, { status: 404 });

  const connected = connection();
  if (!connected) return Response.json({ code: "not_connected" }, { status: 503 });
  if (action === "finish" || action === "leave") wake({ kind: "recipes" });
  return connected.router[action](request);
}
