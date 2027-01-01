import type { Writable } from "node:stream";
import type { BackendRequest } from "@anvil/protocol";
import { gitHubClient } from "@anvil/server/github/client";
import { finishLater, hostInFunction } from "@anvil/server/later";
import { onDirect } from "./direct";
import { onGitHub } from "./github-webhook";
import { requestOf, send, streamifyResponse, type HttpEvent } from "./http";
import { onMcp } from "./mcp";
import { onRelease, settle } from "./settings";
import { onProxy, onServer, onWorker } from "./worker";

hostInFunction();

// Whether people can sign in with GitHub. CloudFront keeps it for a minute, for everybody. Verify also has webhooks sent here,
// because it takes any request.
const onGitHubReady = async () =>
  Response.json({ ready: (await gitHubClient()) !== null }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=60" } });

const notFound = () => Response.json({ code: "not_found" }, { status: 404 });

// The same paths as on the address of anvil, where CloudFront sends them here. See infra/constructs/web.ts.
async function onRequest(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url);
  // A worker from before this route asks by the path that Supabase had.
  const [, earlier] = /^\/rest\/v1\/rpc\/(\w+)$/.exec(pathname) ?? [];
  if (earlier) return onDirect(request, earlier);
  const [, area = "", rest = ""] = /^\/api\/([^/]+)(?:\/(.*))?$/.exec(pathname) ?? [];
  const posted = request.method === "POST";
  if (area === "proxy") return onProxy(request);
  if (area === "mcp" && !rest) return onMcp(request);
  if (area === "direct" && posted) return onDirect(request, rest);
  if (area === "worker" && posted) return onWorker(request, rest);
  if (area === "servers" && posted) return onServer(request, rest);
  if (area === "github" && rest === "ready") return onGitHubReady();
  if (area === "webhooks" && rest === "github" && posted) return onGitHub(request);
  return notFound();
}

async function answered(event: HttpEvent) {
  try {
    await settle();
    return await onRequest(requestOf(event));
  } catch (error) {
    console.error("A request failed", event.rawPath, error instanceof Error ? error.message : "unknown");
    return Response.json({ code: "internal" }, { status: 500 });
  }
}

async function onCall(request: BackendRequest) {
  await onRelease(request.release);
  return { ok: true };
}

// What goes on after an answer does so here, before the function ends. What may take long is for flows.ts.
export const handler = streamifyResponse(async (event: HttpEvent | BackendRequest, stream: Writable) => {
  try {
    if ("requestContext" in event) await send(await answered(event), stream);
    else stream.end(JSON.stringify(await onCall(event)));
  } finally {
    await finishLater();
  }
});
