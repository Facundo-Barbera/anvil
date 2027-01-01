import { createMcpHandler } from "@modelcontextprotocol/server";
import { answer } from "@anvil/server/http";
import { wake } from "@anvil/server/later";
import { errorBody, ToolError } from "@anvil/server/mcp/errors";
import { createServer } from "@anvil/server/mcp/server";
import { botThreads } from "@anvil/server/mcp/threads";
import { authenticateBot } from "@anvil/server/tokens/authenticate";

// AWS takes 6 MB, and a body that is no text arrives a third larger.
const BODY_LIMIT = 4.5 * 1024 * 1024;

const refuse = (status: number, error: unknown, headers?: Record<string, string>) =>
  answer(errorBody(error), status, headers);

// The tools of bots.
export async function onMcp(request: Request) {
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
      { maxRequestBodySize: BODY_LIMIT, maxSubscriptions: 0 },
    );
    const response = await handler.fetch(request);
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    console.error("mcp request failed", error instanceof Error ? error.name : "unknown");
    return refuse(500, error);
  }
}
