import { createMcpHandler } from "@modelcontextprotocol/server";
import { after } from "next/server";
import { answer } from "@/lib/http";
import { errorBody, ToolError } from "@/lib/mcp/errors";
import { createServer } from "@/lib/mcp/server";
import { botThreads } from "@/lib/mcp/threads";
import { recipesChanged } from "@/lib/recipes/advance";
import { connection } from "@/lib/router/server";
import { authenticateBot } from "@/lib/tokens/authenticate";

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
          wake: () => after(() => connection()?.router.dispatch()),
          wakeRecipes: recipesChanged,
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
