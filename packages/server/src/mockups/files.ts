import { mockupKey } from "@anvil/protocol";
import type { AwsAccess } from "../router/aws";
import { presigner } from "../router/presign";
import { ticketOffice } from "../router/tickets";

export const ENTRY = "index.html";
// What a page needs to load what it shows. An address that was kept is worth nothing after that.
const OPENS_MS = 60 * 60_000;
const TRANSFER_SECONDS = 300;

const TYPES: Record<string, string> = {
  avif: "image/avif", css: "text/css; charset=utf-8", csv: "text/csv; charset=utf-8", gif: "image/gif", htm: "text/html; charset=utf-8", html: "text/html; charset=utf-8",
  ico: "image/x-icon", jpeg: "image/jpeg", jpg: "image/jpeg", js: "text/javascript; charset=utf-8", json: "application/json", map: "application/json", md: "text/plain; charset=utf-8",
  mjs: "text/javascript; charset=utf-8", mp3: "audio/mpeg", mp4: "video/mp4", otf: "font/otf", png: "image/png", svg: "image/svg+xml", ttf: "font/ttf", txt: "text/plain; charset=utf-8",
  wasm: "application/wasm", webm: "video/webm", webp: "image/webp", woff: "font/woff", woff2: "font/woff2",
};

const typeOf = (path: string) => TYPES[/\.(\w+)$/.exec(path)?.[1].toLowerCase() ?? ""] ?? "application/octet-stream";

// The files of a mockup, which anybody can have written. They are answered at the address of anvil, so `sandbox` gives each
// document an origin of its own also when it is opened outside of the frame: it has no cookies, no storage and no way into the
// page around it. It loads only its own files, and sends nothing anywhere.
function rulesOf(host: string, ticket: string) {
  const own = `${host}/api/mockups/${ticket}/`;
  return [
    "sandbox allow-scripts allow-forms",
    "default-src 'none'",
    `script-src ${own} 'unsafe-inline' 'unsafe-eval' blob:`,
    `style-src ${own} 'unsafe-inline'`,
    `img-src ${own} data: blob:`,
    `font-src ${own} data:`,
    `media-src ${own} data: blob:`,
    `connect-src ${own} data: blob:`,
    "worker-src blob:",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}

export function mockupFiles(access: AwsAccess, bucket: string, ticketKey: string) {
  const signing = presigner(access, bucket);
  const tickets = ticketOffice(ticketKey);

  async function ask(method: "GET" | "PUT" | "DELETE", version: string, path: string, body?: Buffer<ArrayBuffer>) {
    const { sign } = await signing();
    return fetch(sign({ method, key: mockupKey(version, path), seconds: TRANSFER_SECONDS }), { method, body });
  }

  return {
    async put(version: string, files: { path: string; body: Buffer<ArrayBuffer> }[]) {
      await Promise.all(
        files.map(async ({ path, body }) => {
          const { ok, status } = await ask("PUT", version, path, body);
          if (!ok) throw new Error(`The storage answered ${status} to a file of a mockup`);
        }),
      );
    },

    // Nothing leads to them any more, so one that stays behind is only said in the log.
    async remove(version: string, paths: string[]) {
      const done = await Promise.allSettled(paths.map((path) => ask("DELETE", version, path)));
      const left = done.filter((one) => one.status === "rejected" || !one.value.ok).length;
      if (left) console.error(`${left} files of the mockup version ${version} were not deleted`);
    },

    async text(version: string, path: string) {
      const found = await ask("GET", version, path);
      if (!found.ok) throw new Error(`The storage answered ${found.status} to a file of a mockup`);
      return found.text();
    },

    // Where the browser finds a version. Who makes one has checked that the person reaches it. A document without an origin
    // sends no cookies for its own files, so the address itself says what it opens: one version, for a while.
    addressOf: (version: string) => `/api/mockups/${tickets.issue("mockup", { threadId: version, stateVersion: 1 }, new Date(Date.now() + OPENS_MS))}/${ENTRY}`,

    async open(ticket: string, path: string, host: string): Promise<Response> {
      const headers = {
        "Content-Security-Policy": rulesOf(host, ticket),
        "X-Frame-Options": "SAMEORIGIN",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        // For its scripts, fonts and data, which a document without an origin asks for from outside.
        "Access-Control-Allow-Origin": "*",
      };
      const missing = (status: number, words: string) => new Response(words, { status, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
      const version = tickets.read("mockup", ticket)?.threadId;
      if (!version) return missing(401, "This address is no longer good. Open the mockup in anvil again.");
      const found = await ask("GET", version, path);
      // Without the right to list, a file that is not there is one that nobody may read.
      if (found.status === 404 || found.status === 403) return missing(404, "This mockup has no such file.");
      if (!found.ok) return missing(502, "The file could not be read. Try again.");
      return new Response(found.body, { headers: { ...headers, "Content-Type": typeOf(path), "Cache-Control": "private, max-age=3600" } });
    },
  };
}
