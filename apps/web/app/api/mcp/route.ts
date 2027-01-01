import { createMcpHandler } from "@modelcontextprotocol/server";
import { answer } from "@anvil/server/http";
import { errorBody, ToolError } from "@anvil/server/mcp/errors";
import { createServer } from "@anvil/server/mcp/server";
import { botThreads } from "@anvil/server/mcp/threads";
import { wake } from "@anvil/server/later";
import { authenticateBot } from "@anvil/server/tokens/authenticate";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const VERCEL_BODY_LIMIT = 4.5 * 1024 * 1024;

const refuse = (status: number, error: unknown, headers?: Record<string, string>) =>
  answer(errorBody(error), status, headers);

async function handle(request: Request) {
  try {
    const bot = await authenticateBot(request.headers);
    if (!bot) {
      return refuse(401, new ToolError("unauthorized", "A valid bot token is required."), {
        "WWW-Authenticate": "Bearer",
      });
    }
    if (request.method !== "POST") {
      return refuse(405, new ToolError("invalid_input", "Use POST."), { Allow: "POST" });
    }

    const handler = createMcpHandler(
      () =>
        createServer({
          bot,
          threads: botThreads(),
          wake: () => wake({ kind: "threads" }),
          wakeRecipes: () => wake({ kind: "recipes" }),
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
