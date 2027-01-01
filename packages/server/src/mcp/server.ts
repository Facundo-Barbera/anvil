import { Server, type CallToolResult, type Tool } from "@modelcontextprotocol/server";
import { z } from "zod";
import { errorBody, ToolError } from "./errors";
import { tools, type ToolContext } from "./tools";

const listed = new Map(
  tools.map(({ name, description, input, output, annotations }) => [
    name,
    {
      name,
      description,
      annotations,
      inputSchema: z.toJSONSchema(input, { io: "input" }) as Tool["inputSchema"],
      outputSchema: z.toJSONSchema(output) as Tool["outputSchema"],
    },
  ]),
);

// What the last check of a plan gets, which is all reads. flow_history is only for it: a bot has no one project.
const OF_A_CHECK = ["list_recipes", "status", "flow_history"];
const offeredTo = ({ bot }: ToolContext) => tools.filter(({ name }) => (bot.verifying ? OF_A_CHECK.includes(name) : name !== "flow_history"));

function result(body: Record<string, unknown>, isError = false): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: body,
    ...(isError ? { isError } : {}),
  };
}

// The same as the website does for a read that failed: again for about 8 s, each time after twice the pause, and after a
// slow failure as much later as it took, so that nobody makes a slow moment longer. Not after this long in all, because
// the bot waits.
const FIRST_PAUSE_MS = 250;
const READ_TRIES = 6;
const SLOW_PAUSE_MS = 5_000;
const PATIENCE_MS = 40_000;

// The database says why with a code, and a connection that broke only with a message.
function whyOf(error: unknown) {
  if (!(error instanceof Error)) return "unknown";
  const { code, message } = (error.cause ?? {}) as { code?: string; message?: string };
  return [error.name, error.message, code || message].filter(Boolean).join(": ");
}

async function surely<T>(name: string, ask: () => Promise<T>): Promise<T> {
  const from = Date.now();
  for (let failed = 1; ; failed += 1) {
    const since = Date.now();
    try {
      return await ask();
    } catch (error) {
      if (error instanceof ToolError || failed === READ_TRIES || Date.now() - from > PATIENCE_MS) throw error;
      console.warn("mcp read asked again", name, whyOf(error));
      await new Promise((resolve) => setTimeout(resolve, Math.max(FIRST_PAUSE_MS * 2 ** (failed - 1), Math.min(Date.now() - since, SLOW_PAUSE_MS))));
    }
  }
}

async function callTool(name: string, args: unknown, context: ToolContext) {
  const tool = offeredTo(context).find((candidate) => candidate.name === name);
  if (!tool) throw new ToolError("invalid_input", `There is no tool named ${name}.`);

  const input = tool.input.safeParse(args ?? {});
  if (!input.success) throw new ToolError("invalid_input", z.prettifyError(input.error));

  const run = () => tool.run(input.data, context);
  // Only a read can be asked again without doing something twice.
  return tool.output.parse(await (tool.annotations.readOnlyHint ? surely(name, run) : run()));
}

export function createServer(context: ToolContext) {
  const server = new Server({ name: "anvil", version: "0.1.0" }, { capabilities: { tools: {} } });

  server.setRequestHandler("tools/list", () => ({ tools: offeredTo(context).map(({ name }) => listed.get(name)!) }));
  server.setRequestHandler("tools/call", async ({ params }) => {
    try {
      return result(await callTool(params.name, params.arguments, context));
    } catch (error) {
      if (!(error instanceof ToolError)) {
        console.error("mcp tool failed", params.name, whyOf(error));
      }
      return result(errorBody(error), true);
    }
  });

  return server;
}
