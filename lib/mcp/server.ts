import { Server, type CallToolResult, type Tool } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ThreadError } from "@/lib/contracts/pr4";
import { errorBody } from "./errors";
import { tools, type ToolContext } from "./tools";

const listed = tools.map(({ name, description, input, output, annotations }) => ({
  name,
  description,
  annotations,
  inputSchema: z.toJSONSchema(input, { io: "input" }) as Tool["inputSchema"],
  outputSchema: z.toJSONSchema(output) as Tool["outputSchema"],
}));

function result(body: Record<string, unknown>, isError = false): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(body) }],
    structuredContent: body,
    ...(isError ? { isError } : {}),
  };
}

async function callTool(name: string, args: unknown, context: ToolContext) {
  const tool = tools.find((candidate) => candidate.name === name);
  if (!tool) throw new ThreadError("invalid_input", `There is no tool named ${name}.`);

  const input = tool.input.safeParse(args ?? {});
  if (!input.success) throw new ThreadError("invalid_input", z.prettifyError(input.error));

  return tool.output.parse(await tool.run(input.data, context));
}

export function createServer(context: ToolContext) {
  const server = new Server({ name: "anvil", version: "0.1.0" }, { capabilities: { tools: {} } });

  server.setRequestHandler("tools/list", () => ({ tools: listed }));
  server.setRequestHandler("tools/call", async ({ params }) => {
    try {
      return result(await callTool(params.name, params.arguments, context));
    } catch (error) {
      if (!(error instanceof ThreadError)) {
        console.error("mcp tool failed", params.name, error instanceof Error ? error.name : "unknown");
      }
      return result(errorBody(error), true);
    }
  });

  return server;
}
