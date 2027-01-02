import { wake } from "@anvil/server/later";
import { connection } from "@anvil/server/router/server";

const ACTIONS = ["boot", "next", "storage", "heartbeat", "artifact", "plan", "progress", "models", "finish", "leave", "journal", "history", "mockups"] as const;

// What the worker of a machine asks and says.
export async function onWorker(request: Request, name: string) {
  const action = ACTIONS.find((known) => known === name);
  if (!action) return Response.json({ code: "not_found" }, { status: 404 });

  const connected = connection();
  if (!connected) return Response.json({ code: "not_connected" }, { status: 503 });
  if (action === "finish" || action === "leave") wake({ kind: "recipes" });
  return connected.router[action](request);
}

// What the container of a dev server on Fargate asks and says.
export async function onServer(request: Request, action: string) {
  if (action !== "boot" && action !== "report") return Response.json({ code: "not_found" }, { status: 404 });
  const connected = connection();
  return connected ? connected.servers[action](request) : Response.json({ code: "not_connected" }, { status: 503 });
}

// What git and gh of a machine read. The proxy refuses everything else itself, with a sentence that they show.
export async function onProxy(request: Request) {
  const connected = connection();
  return connected ? connected.router.proxy(request) : Response.json({ message: "anvil is not connected" }, { status: 503 });
}
