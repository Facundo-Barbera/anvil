import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, request as ask, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { openTicketText, serverPaths, serverPort, type ServerGrant } from "@anvil/protocol";

const COOKIE = "__Host-anvil-server";
// What belongs to one connection and not to the request, and what only says how the request came here.
const NOT_PASSED = /^(connection|keep-alive|proxy-.*|te|trailer|transfer-encoding|upgrade|via|forwarded|x-forwarded-.*|x-amz-cf-id|cloudfront-.*)$/;

const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

const page = (response: ServerResponse, status: number, text: string, headers: Record<string, string> = {}) =>
  void response
    .writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...headers })
    .end(`<!doctype html><meta name="viewport" content="width=device-width"><title>anvil</title><body style="font:16px system-ui;padding:2rem"><p>${text}</p>`);

type Gate = Pick<ServerGrant, "openKey" | "openUrl"> & { port: number };

// The door of a dev server. Only somebody with a ticket of anvil gets in, and anvil gives one only to the owner. The ticket
// becomes a cookie that ends with this run.
export function serverGate({ openKey, openUrl, port }: Gate) {
  const session = randomBytes(32).toString("base64url");
  const used = new Map<string, number>();
  const local = `localhost:${port}`;
  let ready = false;
  let open = 0;
  let usedAt = Date.now();

  const isIn = ({ cookie = "" }: IncomingHttpHeaders) =>
    cookie.split(/; */).some((item) => item.startsWith(`${COOKIE}=`) && same(Buffer.from(item.slice(COOKIE.length + 1)), Buffer.from(session)));

  function takes(ticket: string) {
    const now = Date.now();
    for (const [nonce, expires] of used) if (expires <= now) used.delete(nonce);
    const [until = "", nonce = "", signature = ""] = ticket.split(".");
    const expires = Number(until);
    const expected = createHmac("sha256", openKey).update(openTicketText(expires, nonce)).digest();
    if (!nonce || !(expires > now) || used.has(nonce) || !same(Buffer.from(signature, "base64url"), expected)) return false;
    used.set(nonce, expires);
    return true;
  }

  // The dev server sees its own local address, because many refuse to answer to another one. It never sees the cookie.
  function passedOn(headers: IncomingHttpHeaders) {
    const passed: IncomingHttpHeaders = Object.fromEntries(Object.entries(headers).filter(([name]) => !NOT_PASSED.test(name)));
    const cookies = headers.cookie?.split(/; */).filter((item) => !item.startsWith(`${COOKIE}=`)).join("; ");
    if (cookies) passed.cookie = cookies;
    else delete passed.cookie;
    if (headers.origin && headers.origin === `https://${headers.host}`) passed.origin = `http://${local}`;
    return { ...passed, host: local };
  }

  // One that is open counts as use until it ends.
  function using(ending: Duplex | ServerResponse) {
    open++;
    ending.once("close", () => {
      open--;
      usedAt = Date.now();
    });
  }

  const toServer = (request: IncomingMessage, headers: IncomingHttpHeaders) =>
    ask({ host: "localhost", port, method: request.method, path: request.url, headers });

  function pass(request: IncomingMessage, response: ServerResponse) {
    const asked = toServer(request, passedOn(request.headers));
    asked.once("response", (answer) => {
      const headers = Object.fromEntries(Object.entries(answer.headers).filter(([name]) => !NOT_PASSED.test(name)));
      const { location } = headers;
      if (typeof location === "string" && location.startsWith(`http://${local}`)) headers.location = location.slice(`http://${local}`.length) || "/";
      response.writeHead(answer.statusCode ?? 502, headers);
      answer.pipe(response);
      answer.once("error", () => response.destroy());
    });
    asked.once("error", () => (response.headersSent ? response.destroy() : page(response, 502, "The dev server does not answer.")));
    response.once("close", () => asked.destroy());
    request.pipe(asked);
  }

  function enter(url: URL, response: ServerResponse) {
    if (!takes(url.searchParams.get("ticket") ?? "")) return page(response, 403, "This link was used or is too old. Open the dev server in anvil again.");
    // Only a place of this server.
    const to = new URL(url.searchParams.get("to") ?? "/", "http://server");
    response
      .writeHead(303, {
        Location: to.host === "server" ? `${to.pathname.replace(/^\/{2,}/, "/")}${to.search}` : "/",
        "Set-Cookie": `${COOKIE}=${session}; Path=/; Secure; HttpOnly; SameSite=Lax`,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      })
      .end();
  }

  function answer(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(`http://server${request.url?.startsWith("/") ? request.url : "/"}`);
    if (url.pathname === serverPaths.health) return void response.writeHead(204).end();
    if (request.method === "GET" && url.pathname === serverPaths.open) return enter(url, response);
    if (!isIn(request.headers)) {
      const isPage = request.method === "GET" && request.headers.accept?.includes("text/html");
      if (!isPage) return page(response, 401, "Only its owner opens this dev server, in anvil.");
      const place = new URL(openUrl);
      place.searchParams.set("to", request.url ?? "/");
      return void response.writeHead(303, { Location: place.href, "Cache-Control": "no-store" }).end();
    }
    using(response);
    if (!ready) return page(response, 503, "The dev server is starting. This page opens it when it is ready.", { Refresh: "3" });
    pass(request, response);
  }

  function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    socket.on("error", () => socket.destroy());
    if (!ready || !isIn(request.headers)) return void socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    using(socket);
    const asked = toServer(request, { ...passedOn(request.headers), connection: "Upgrade", upgrade: request.headers.upgrade });
    asked.once("upgrade", (answer, server, first) => {
      const lines = answer.rawHeaders.flatMap((name, at) => (at % 2 ? [] : [`${name}: ${answer.rawHeaders[at + 1]}`]));
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join("\r\n")}\r\n\r\n`);
      if (first.length) socket.write(first);
      if (head.length) server.write(head);
      server.on("error", () => socket.destroy());
      server.once("close", () => socket.destroy());
      // A dev server that leaves its end open would count as used for ever.
      for (const over of ["end", "close"]) socket.once(over, () => server.destroy());
      server.pipe(socket).pipe(server);
    });
    // It answered without changing to a WebSocket.
    asked.once("response", (answer) => {
      answer.resume();
      socket.end(`HTTP/1.1 ${answer.statusCode} ${answer.statusMessage}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    });
    asked.once("error", () => socket.destroy());
    asked.end();
  }

  // CloudFront keeps its connections for a minute, so they must not end here first.
  const server = createServer({ keepAliveTimeout: 65_000, requestTimeout: 0 }, answer).on("upgrade", upgrade);

  return {
    listen: (at = serverPort) => new Promise<void>((resolve, reject) => server.once("error", reject).listen(at, resolve)),
    // From now on it can also be idle.
    setReady() {
      ready = true;
      usedAt = Date.now();
    },
    idleFor: () => (ready && !open ? Date.now() - usedAt : 0),
  };
}
