import "server-only";
import { call, row } from "../database/client";
import { sql } from "../database/sql";
import { bearer } from "../http";
import { connection } from "../router/server";
import { e2e } from "../test-people";
import { hashToken, isToken } from "./token";

// projectIds is null for a token that reaches every project.
// With verifying it is no bot: a thread that works on anvil itself, which only reads what its owner has in its project,
// or without threadId what the test person has.
export type BotIdentity = { id: string; ownerId: string; tokenId: string; projectIds: string[] | null; verifying?: { threadId: string | null } };

// The tickets that the thread has, for as long as its turn runs: the one that is for the test person, and the one that also
// opens its test sessions.
async function authenticateCheck(token: string): Promise<BotIdentity | null> {
  const router = connection()?.router;
  if (await router?.testTicketOf("test-bot", token)) {
    const person = await call<string | null>("test_person", { p_email: e2e.emails[0] }, "Loading the test person");
    return person === null ? null : { id: "", ownerId: person, tokenId: "", projectIds: null, verifying: { threadId: null } };
  }
  const ticket = await router?.testTicketOf("test-session", token);
  if (!ticket) return null;
  const thread = await row<{ owner_id: string; project_id: string }>("Loading the thread of the ticket", sql`
    select owner_id, project_id from threads where id = ${ticket.threadId} and project_id is not null`);
  return thread && { id: "", ownerId: thread.owner_id, tokenId: "", projectIds: [thread.project_id], verifying: { threadId: ticket.threadId } };
}

export async function authenticateBot(headers: Headers): Promise<BotIdentity | null> {
  const token = bearer(headers);
  if (!isToken(token)) return authenticateCheck(token);

  const [known] = await call<{ client_id: string; owner_id: string; token_id: string; project_ids: string[] | null }[]>(
    "authenticate_client_token", { presented_hash: hashToken(token) }, "Checking the token");
  return known ? { id: known.client_id, ownerId: known.owner_id, tokenId: known.token_id, projectIds: known.project_ids } : null;
}
