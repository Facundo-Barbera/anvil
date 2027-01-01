import "server-only";
import { bearer } from "../http";
import { verifiedRun } from "../recipes/session";
import { connection } from "../router/server";
import { adminClient } from "../supabase/admin";
import { hashToken, isToken } from "./token";

// projectIds is null for a token that reaches every project.
// With verifying it is no bot: the last check of a plan, which only reads what the owner of its run has in its project.
export type BotIdentity = { id: string; ownerId: string; tokenId: string; projectIds: string[] | null; verifying?: { threadId: string } };

// The ticket that the check has for its test sessions, for as long as its turn runs.
async function authenticateCheck(token: string): Promise<BotIdentity | null> {
  const ticket = await connection()?.router.testSessionOf(token);
  const run = ticket && (await verifiedRun(ticket.threadId));
  return run ? { id: "", ownerId: run.owner_id, tokenId: "", projectIds: [run.project_id], verifying: { threadId: ticket.threadId } } : null;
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
