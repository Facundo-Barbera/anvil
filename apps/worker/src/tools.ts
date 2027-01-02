import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createMcpHandler, Server, type Tool } from "@modelcontextprotocol/server";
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

function mcpServer(tools: WorkerTool[]) {
  const server = new Server({ name: TOOL_SERVER, version: "1.0.0" }, { capabilities: { tools: {} } });
  const listed = tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema: inputSchema as Tool["inputSchema"] }));
  server.setRequestHandler("tools/list", () => ({ tools: listed }));
  server.setRequestHandler("tools/call", async ({ params }) => {
    const tool = tools.find(({ name }) => name === params.name);
    if (!tool) return answer(`There is no tool named ${params.name}.`, true);
    const input = z.fromJSONSchema(tool.inputSchema).safeParse(params.arguments ?? {});
    if (!input.success) return answer(z.prettifyError(input.error), true);
    return tool.run(input.data).catch((error: unknown) => answer(error instanceof Error ? error.message : "The tool failed", true));
  });
  return server;
}

// The tools of anvil as an MCP server on this machine, for any agent. Only who has its password can use it, because every
// command reaches this port. Its streams say something all the time, so that no client gives up on a tool that takes long.
export async function serveTools(tools: WorkerTool[]) {
  const password = `Bearer ${randomBytes(32).toString("base64url")}`;
  const handler = createMcpHandler(() => mcpServer(tools), { responseMode: "sse", onerror: (error) => console.error(`The tool server: ${error.message}`) });
  const server = createServer((request, response) => {
    void (async () => {
      if (request.headers.authorization !== password) return response.writeHead(401).end();
      const gone = new AbortController();
      response.once("close", () => gone.abort());
      const { method = "GET", headers } = request;
      const answered = await handler.fetch(
        new Request(`http://127.0.0.1${request.url ?? "/"}`, {
          method,
          headers: Object.entries(headers).flatMap(([name, value]): [string, string][] => (value === undefined ? [] : [[name, String(value)]])),
          signal: gone.signal,
          ...(method === "POST" ? { body: Readable.toWeb(request) as ReadableStream, duplex: "half" } : {}),
        }),
      );
      response.writeHead(answered.status, Object.fromEntries(answered.headers));
      if (answered.body) await pipeline(Readable.fromWeb(answered.body as Parameters<typeof Readable.fromWeb>[0]), response);
      else response.end();
    })().catch((error: unknown) => {
      // An agent that ended, or that stopped a tool, closes its connection.
      if (!response.destroyed) console.error(`The tool server failed: ${error instanceof Error ? error.message : "unknown"}`);
      response.destroy();
    });
  });
  server.requestTimeout = 0;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    name: TOOL_SERVER,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`,
    headers: { Authorization: password },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

export type ToolServer = Awaited<ReturnType<typeof serveTools>>;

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
