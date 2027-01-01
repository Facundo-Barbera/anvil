import type { Writable } from "node:stream";
import type { BackendRequest } from "@anvil/protocol";
import { finishLater, hostBackend } from "@anvil/server/later";
import { onGitHub } from "./github-webhook";
import { requestOf, send, streamifyResponse, type HttpEvent } from "./http";
import { onMcp } from "./mcp";
import { settle } from "./settings";
import { onTick } from "./tick";
import { onWake } from "./wake";
import { onProxy, onServer, onWorker } from "./worker";

hostBackend(onWake);

const notFound = () => Response.json({ code: "not_found" }, { status: 404 });

// The same paths as the website has, which sends them on here. See rewrites in apps/web/next.config.ts.
async function onRequest(request: Request): Promise<Response> {
  const [, area = "", rest = ""] = /^\/api\/([^/]+)(?:\/(.*))?$/.exec(new URL(request.url).pathname) ?? [];
  const posted = request.method === "POST";
  if (area === "proxy") return onProxy(request);
  if (area === "mcp" && !rest) return onMcp(request);
  if (area === "worker" && posted) return onWorker(request, rest);
  if (area === "servers" && posted) return onServer(request, rest);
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
  await settle("settings" in request);
  if ("tick" in request) return onTick(request.tick);
  if ("wake" in request) await onWake(request.wake);
  return { ok: true };
}

// One function for everything, so that what goes on for one request finds it warm for the next. What goes on after an
// answer does so here, before the function ends.
export const handler = streamifyResponse(async (event: HttpEvent | BackendRequest, stream: Writable) => {
  try {
    if ("requestContext" in event) await send(await answered(event), stream);
    else stream.end(JSON.stringify(await onCall(event)));
  } finally {
    await finishLater();
  }
});
