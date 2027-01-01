import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createMcpHandler, Server, type Tool } from "@modelcontextprotocol/server";
import { z } from "zod";
import { TOOL_SERVER } from "./managed-settings.js";
import { answer, type WorkerTool } from "./tools.js";

const BODY_LIMIT = 32 * 1024 * 1024;

// How an agent reaches the tools of anvil.
export type ToolServer = { url: string; token: string; names: string[] };

function mcpServer(tools: WorkerTool[]) {
  const server = new Server({ name: TOOL_SERVER, version: "1.0.0" }, { capabilities: { tools: {} } });
  const schemas = new Map(tools.map(({ name, inputSchema }) => [name, z.fromJSONSchema(inputSchema)]));
  server.setRequestHandler("tools/list", () => ({
    tools: tools.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema: inputSchema as Tool["inputSchema"],
      // Claude Code waits for this server, and may still leave the tools out of the prompt until it looks for them.
      _meta: { "anthropic/alwaysLoad": false },
    })),
  }));
  server.setRequestHandler("tools/call", async ({ params }) => {
    const tool = tools.find(({ name }) => name === params.name);
    if (!tool) return answer(`There is no tool named ${params.name}`, true);
    const input = schemas.get(tool.name)!.safeParse(params.arguments ?? {});
    if (!input.success) return answer(z.prettifyError(input.error), true);
    return tool.run(input.data).catch((error) => answer(error instanceof Error ? error.message : "The tool failed", true));
  });
  return server;
}

// The tools of anvil as an MCP server on this machine, for any agent. Only who has the token can use it. An answer is a
// stream from the start, because a tool can take an hour and a client gives up on a silent connection.
export async function serveTools(tools: WorkerTool[]): Promise<ToolServer & { close(): Promise<void> }> {
  const token = randomBytes(32).toString("base64url");
  const handler = createMcpHandler(() => mcpServer(tools), { responseMode: "sse", maxRequestBodySize: BODY_LIMIT, maxSubscriptions: 0 });

  async function serve(request: IncomingMessage, response: ServerResponse) {
    if (request.headers.authorization !== `Bearer ${token}`) return response.writeHead(401).end();
    const gone = new AbortController();
    response.once("close", () => gone.abort());
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(name, String(value));
    const hasBody = request.method !== "GET" && request.method !== "HEAD";
    const reply = await handler.fetch(
      new Request(new URL(request.url ?? "/", url), {
        method: request.method,
        headers,
        signal: gone.signal,
        ...(hasBody ? { body: Readable.toWeb(request) as ReadableStream, duplex: "half" } : {}),
      }),
    );
    response.writeHead(reply.status, Object.fromEntries(reply.headers));
    response.flushHeaders();
    if (!reply.body) return response.end();
    // The agent can hang up before the answer ends, when somebody stops it.
    await pipeline(Readable.fromWeb(reply.body as Parameters<typeof Readable.fromWeb>[0]), response).catch(() => {});
  }

  const server = createServer((request, response) => {
    serve(request, response).catch((error) => {
      console.error(`A tool could not be asked: ${error instanceof Error ? error.message : "unknown"}`);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  server.requestTimeout = 0;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;

  return {
    url,
    token,
    names: tools.map(({ name }) => name),
    async close() {
      server.closeAllConnections();
      server.close();
      await handler.close();
    },
  };
}
