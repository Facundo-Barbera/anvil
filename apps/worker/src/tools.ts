import { createSdkMcpServer, type McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { TOOL_SERVER } from "./managed-settings.js";

type Answer = { content: { type: "text"; text: string }[]; isError: boolean };

export interface WorkerTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run(input: unknown): Promise<Answer>;
}

export const answer = (text: string, isError = false): Answer => ({ content: [{ type: "text", text }], isError });

export const allowedNames = (tools: WorkerTool[]) => tools.map(({ name }) => `mcp__${TOOL_SERVER}__${name}`);

function shapeOf(schema: Record<string, unknown>) {
  const converted = z.fromJSONSchema(schema);
  if (!(converted instanceof z.ZodObject)) throw new Error("A tool input must be an object");
  return converted.shape;
}

export function toolServers(tools: WorkerTool[]): Record<string, McpServerConfig> {
  if (!tools.length) return {};
  return {
    [TOOL_SERVER]: createSdkMcpServer({
      name: TOOL_SERVER,
      tools: tools.map(({ name, description, inputSchema, run }) => ({
        name,
        description,
        inputSchema: shapeOf(inputSchema),
        handler: (input) => run(input),
      })),
    }),
  };
}
