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

type Looked = { state_version: number; parts: Pick<Row, "seq" | "part">[] };

// What a turn did since `from`, in one question, because every page with an open thread asks it again and again.
export async function lookAt(ownerId: string, threadId: string, turn: { stateVersion: number; from: number }) {
  const { data, error } = await adminClient()
    .from("threads")
    .select("state_version, parts:thread_parts(seq, part)")
    .eq("id", threadId)
    .eq("owner_id", ownerId)
    .eq("parts.state_version", turn.stateVersion)
    .gte("parts.seq", turn.from)
    .order("seq", { referencedTable: "parts" })
    .maybeSingle<Looked>();
  if (error) throw new Error(`Looking at the thread failed: ${error.code}`);
  return data && { version: data.state_version, parts: data.parts.map(({ part }) => part) };
}

export async function listParts(threadId: string, turn?: { stateVersion: number; from: number }) {
  const rows: Row[] = [];
  for (;;) {
    let query = adminClient().from("thread_parts").select("state_version, seq, part").eq("thread_id", threadId);
    if (turn) query = query.eq("state_version", turn.stateVersion).gte("seq", turn.from);
    const { data, error } = await query
      .order("state_version")
      .order("seq")
      .range(rows.length, rows.length + PAGE - 1)
      .returns<Row[]>();
    if (error) throw new Error(`Loading the progress failed: ${error.code}`);
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}
