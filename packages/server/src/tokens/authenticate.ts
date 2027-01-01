import "server-only";
import { bearer } from "../http";
import { databaseError } from "../passing";
import { connection } from "../router/server";
import { adminClient } from "../supabase/admin";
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
    const { data: person, error } = await adminClient().rpc("test_person", { p_email: e2e.emails[0] });
    if (error) throw databaseError("Loading the test person", error);
    return person && { id: "", ownerId: person as string, tokenId: "", projectIds: null, verifying: { threadId: null } };
  }
  const ticket = await router?.testTicketOf("test-session", token);
  if (!ticket) return null;
  const { data: thread, error } = await adminClient()
    .from("threads")
    .select("owner_id, project_id")
    .eq("id", ticket.threadId)
    .not("project_id", "is", null)
    .maybeSingle<{ owner_id: string; project_id: string }>();
  if (error) throw databaseError("Loading the thread of the ticket", error);
  return thread && { id: "", ownerId: thread.owner_id, tokenId: "", projectIds: [thread.project_id], verifying: { threadId: ticket.threadId } };
}

export async function authenticateBot(headers: Headers): Promise<BotIdentity | null> {
  const token = bearer(headers);
  if (!isToken(token)) return authenticateCheck(token);

  const { data, error } = await adminClient()
    .rpc("authenticate_client_token", { presented_hash: hashToken(token) })
    .maybeSingle<{ client_id: string; owner_id: string; token_id: string; project_ids: string[] | null }>();
  if (error) throw new Error(`Token check failed: ${error.code}`);

  return data && { id: data.client_id, ownerId: data.owner_id, tokenId: data.token_id, projectIds: data.project_ids };
}
