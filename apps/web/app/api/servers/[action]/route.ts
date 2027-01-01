import { answer } from "@anvil/server/http";
import { connection } from "@anvil/server/router/server";

export const maxDuration = 300;

// What the container of a dev server on Fargate asks and says.
export async function POST(request: Request, { params }: RouteContext<"/api/servers/[action]">) {
  const { action } = await params;
  if (action !== "boot" && action !== "report") return answer({ code: "not_found" }, 404);
  const connected = connection();
  return connected ? connected.servers[action](request) : answer({ code: "not_connected" }, 503);
}
