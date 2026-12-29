import { createMcpHandler } from "@modelcontextprotocol/server";
import { after } from "next/server";
import { ThreadError } from "@/lib/contracts/pr4";
import { errorBody } from "@/lib/mcp/errors";
import { createServer } from "@/lib/mcp/server";
import { services } from "@/lib/mcp/services";
import { authenticateClient } from "@/lib/tokens/authenticate";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const VERCEL_BODY_LIMIT = 4.5 * 1024 * 1024;

function refuse(status: number, error: unknown, headers: Record<string, string> = {}) {
  return Response.json(errorBody(error), {
    status,
    headers: { "Cache-Control": "private, no-store", ...headers },
  });
}

async function handle(request: Request) {
  try {
    const client = await authenticateClient(request.headers.get("authorization"));
    if (!client) {
      return refuse(401, new ThreadError("unauthorized", "A valid bot token is required."), {
        "WWW-Authenticate": "Bearer",
      });
    }
    if (request.method !== "POST") {
      return refuse(405, new ThreadError("invalid_input", "Use POST."), { Allow: "POST" });
    }

    const { threads, worker } = services();
    const handler = createMcpHandler(
      () =>
        createServer({
          bot: { id: client.clientId, ownerId: client.ownerId },
          threads,
          wake: (threadId) => {
            if (worker) after(() => worker.run(threadId));
          },
        }),
      { maxRequestBodySize: VERCEL_BODY_LIMIT, maxSubscriptions: 0 },
    );
    const response = await handler.fetch(request);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    console.error("mcp request failed", error instanceof Error ? error.name : "unknown");
    return refuse(500, error);
  }
}

export { handle as GET, handle as POST, handle as DELETE };
