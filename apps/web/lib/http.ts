import { ORIGIN } from "@/lib/mcp/links";

export const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store", ...headers } });

// What changes something is only taken from anvil's own pages.
export function isOwnPage(request: Request) {
  const origin = request.headers.get("origin") ?? "";
  return origin === ORIGIN || (URL.canParse(origin) && new URL(origin).host === request.headers.get("host"));
}

export const bearer = (headers: Headers) => /^Bearer +(\S+)$/i.exec(headers.get("authorization") ?? "")?.[1] ?? "";

// Git sends what it knows as a password, with any name.
export function password(headers: Headers) {
  const given = /^Basic +(\S+)$/i.exec(headers.get("authorization") ?? "")?.[1] ?? "";
  return Buffer.from(given, "base64").toString().split(":")[1] ?? "";
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
