import { createSdkMcpServer, type McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { ArtifactApi, ToolContext, WorkerTool } from "../contracts/pr12.js";
import { webAppTool } from "../devserver/web-app.js";
import { TOOL_SERVER } from "./managed-settings.js";
import type { Profile } from "@anvil/protocol";

const noStorage = () => Promise.reject(new Error("anvil has no place to store artifacts yet"));

const artifacts: ArtifactApi = { reserve: noStorage, complete: noStorage };

export function toolsFor(profile: Profile, context: Omit<ToolContext, "artifacts">): WorkerTool[] {
  return profile === "devserver" ? [webAppTool({ ...context, artifacts })] : [];
}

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
