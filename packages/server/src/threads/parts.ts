import "server-only";
import { rows } from "../database/client";
import { sql } from "../database/sql";
import type { Progress, ThreadPart } from "@anvil/protocol";

export type Row = { state_version: number; seq: number; part: ThreadPart };

export async function saveParts(threadId: string, stateVersion: number, { from, parts }: Progress) {
  const progress = parts.map((part, index) => ({ seq: from + index, part }));
  await rows("Saving the progress", sql`
    insert into thread_parts (thread_id, state_version, seq, part)
    select ${threadId}, ${stateVersion}, seq, part from jsonb_to_recordset(${JSON.stringify(progress)}) as p (seq integer, part jsonb)
    on conflict (thread_id, state_version, seq) do update set part = excluded.part`);
}
