import "server-only";
import { call } from "./database/client";
import { randomBytes } from "node:crypto";
import type { Direct } from "@anvil/protocol";
import { ORIGIN } from "./mcp/links";

// Where a machine asks about its thread. It is the backend itself, without the website in between.
export const directUrl = () => process.env.ANVIL_AWS_BACKEND_URL || ORIGIN;

// Lets a machine ask about its thread, or the machines function about all machines, without a ticket that has to be renewed.
export async function directAccess(threadId?: string): Promise<Direct> {
  const key = randomBytes(32).toString("base64url");
  await call("issue_direct_key", { p_key: key, p_thread_id: threadId });
  return { url: directUrl(), key };
}
