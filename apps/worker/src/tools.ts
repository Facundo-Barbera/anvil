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

// The website answers it with the ticket of the worker, so the machine needs no access to the database.
export const historyTool = (ask: (wanted: unknown) => Promise<string>): WorkerTool => ({
  name: "flow_history",
  description:
    "Read how long the flows of this project took and what they cost. Without runs it lists the newest flows, 20 at a time. With runs it gives for each one, in minutes:seconds: total, from its first step to the last one that ended; gaps, while no step ran; for each step, took in all its rounds and alone, while nothing else ran; and every round of every step with its times, its thread and what its review said. Steps at the same time overlap, so they can add up to more than total. cost has what the run used and cost_by_round the same for each round, which add up to it: calls, tokens, model_usd at the prices of the API, machine_hours and machine_usd at list price. input_tokens has cached_tokens and cache_write_tokens in it, and less_exact counts calls that cost more than it says. A step outside of a loop counts in round 1, and round null is what ran before a step was started again. It only reads, and a run that is missing in the answer is not one of this project.",
  inputSchema: {
    type: "object",
    properties: {
      runs: { type: "array", items: { type: "string" }, description: "Ids of flows, such as run_..." },
      before: { type: "string", description: "For older ones in the list: the started_at of the last one you got" },
    },
    additionalProperties: false,
  },
  run: async (input) => answer(await ask(input)),
});
