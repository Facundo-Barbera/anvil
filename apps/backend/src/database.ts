import type { DatabaseReply } from "@anvil/protocol";
import { run } from "@anvil/server/database/connection";
import type { Sql } from "@anvil/server/database/sql";

// Asks the database what the rest of the backend, which is outside of its network, wants to know. See DatabaseAccess in infra.
export async function handler(question: Sql): Promise<DatabaseReply> {
  try {
    return { rows: await run(question) };
  } catch (error) {
    const { code, message, detail } = error as { code?: string; message: string; detail?: string };
    return { error: { code, message, detail } };
  }
}
