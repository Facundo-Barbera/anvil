import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { request as ask } from "node:https";
import type { AddressInfo } from "node:net";
import { pipeline } from "node:stream/promises";

// Where OpenCode asks its models with a key. Each protocol has its own place and its own header for the key.
const PLACES = [
  { header: "x-api-key", base: "https://opencode.ai/inference/anthropic/v1" },
  { header: "x-goog-api-key", base: "https://opencode.ai/inference/google/v1beta" },
  { header: "authorization", base: "https://opencode.ai/inference/openai/v1" },
] as const;
// They are about this connection, and not the next one.
const OWN = ["connection", "host", "keep-alive", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"];

// What OpenCode gets instead of the key of the account.
export type KeyRelay = { url: string; token: string };

// The key stays in this process. The tools of OpenCode read files as OpenCode itself, and no rule about paths holds
// against a link, so nothing that it can read has the key. The token only opens this relay, until the turn ends.
export async function serveKey(key: string): Promise<KeyRelay & { close(): void }> {
  const token = randomBytes(32).toString("base64url");

  async function pass(request: IncomingMessage, response: ServerResponse) {
    const place = PLACES.find(({ header }) => request.headers[header]);
    const given = place && String(request.headers[place.header]).replace(/^Bearer /, "");
    if (!place || given !== token) return void response.writeHead(401).end();
    const url = new URL(`${place.base}${request.url}`);
    if (!url.href.startsWith(`${place.base}/`) || /%2f|%5c/i.test(url.pathname)) return void response.writeHead(400).end();

    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !OWN.includes(name)));
    headers[place.header] = place.header === "authorization" ? `Bearer ${key}` : key;
    const gone = new AbortController();
    response.once("close", () => gone.abort());
    const asked = ask(url, { method: request.method, headers, signal: gone.signal });
    // One that comes after the answer began ends the answer too.
    asked.on("error", () => {});
    request.pipe(asked);
    const [answer] = (await once(asked, "response")) as [IncomingMessage];
    response.writeHead(answer.statusCode ?? 502, Object.fromEntries(Object.entries(answer.headers).filter(([name]) => !OWN.includes(name))));
    response.flushHeaders();
    await pipeline(answer, response);
  }

  const server = createServer((request, response) => {
    pass(request, response).catch((error: unknown) => {
      // OpenCode hung up, which is how it stops an answer.
      if (response.destroyed) return;
      console.error(`OpenCode could not reach its models: ${error instanceof Error ? error.message : "unknown"}`);
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
  });
  server.requestTimeout = 0;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token,
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}
