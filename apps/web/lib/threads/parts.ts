import "server-only";
import type { Progress, ThreadPart } from "@anvil/protocol";
import { adminClient } from "@/lib/supabase/admin";

// More rows than this never come in one answer.
export const PAGE = 1000;

export type Row = { state_version: number; seq: number; part: ThreadPart };

export async function saveParts(threadId: string, stateVersion: number, { from, parts }: Progress) {
  const rows = parts.map((part, index) => ({
    thread_id: threadId,
    state_version: stateVersion,
    seq: from + index,
    part,
  }));
  const { error } = await adminClient().from("thread_parts").upsert(rows);
  if (error) throw new Error(`Saving the progress failed: ${error.code}`);
}

export async function listParts(threadId: string) {
  const rows: Row[] = [];
  for (;;) {
    const { data, error } = await adminClient()
      .from("thread_parts")
      .select("state_version, seq, part")
      .eq("thread_id", threadId)
      .order("state_version")
      .order("seq")
      .range(rows.length, rows.length + PAGE - 1)
      .returns<Row[]>();
    if (error) throw new Error(`Loading the progress failed: ${error.code}`);
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}
