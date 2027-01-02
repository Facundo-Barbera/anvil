import { createHmac, timingSafeEqual } from "node:crypto";

// What opens the test people of anvil, and what reads its MCP as the first one.
export type TestTicket = "test-session" | "test-bot";
export type TicketKind = "boot" | "save" | "worker" | "server-boot" | "server" | "mockup" | TestTicket;
// One of a dev server has its project and the number of its start, and one of a mockup the id of its version.
export type Ticket = { threadId: string; stateVersion: number };

const sign = (key: string, kind: TicketKind, body: string) =>
  createHmac("sha256", key).update(`anvil:${kind}:${body}`).digest();

export function ticketOffice(key: string) {
  if (Buffer.byteLength(key) < 32) throw new Error("The worker ticket key needs at least 32 bytes");

  const read = (kind: TicketKind, token: string): Ticket | null => {
    const [body, signature, extra] = token.split(".");
    if (!body || !signature || extra !== undefined) return null;
    const given = Buffer.from(signature, "base64url");
    const expected = sign(key, kind, body);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const [threadId, stateVersion, expires] = JSON.parse(Buffer.from(body, "base64url").toString()) as [
      string,
      number,
      number,
    ];
    return expires > Date.now() ? { threadId, stateVersion } : null;
  };

  return {
    issue(kind: TicketKind, { threadId, stateVersion }: Ticket, expires: Date) {
      const body = Buffer.from(JSON.stringify([threadId, stateVersion, expires.getTime()])).toString("base64url");
      return `${body}.${sign(key, kind, body).toString("base64url")}`;
    },
    read,
    readAny: (token: string) => read("worker", token) ?? read("boot", token) ?? read("save", token),
  };
}
