import "server-only";
import type { ThreadPart } from "@anvil/protocol";
import { e2e } from "@/lib/access";
import type { Owner } from "@/lib/session";
import { adminClient } from "@/lib/supabase/admin";

// Each mark is another one as soon as what it stands for would look different. See the migration look.
export type Look = {
  threads?: string;
  runs?: string;
  view?: string | null;
  run?: string | null;
  // The turn of the thread that is open, and what is new in it.
  version?: number;
  seen?: string;
  parts?: ThreadPart[];
};

export type Question = {
  marks: boolean;
  rehearsals: boolean;
  thread?: string;
  turn?: number;
  from?: number;
  seen?: string;
  run?: string;
};

// The mark goes with what it stands for. It has to be read before that, so that a change in between is only loaded twice.
export const MARK = "x-anvil-mark";

async function ask<T>(name: string, args: Record<string, unknown>) {
  const { data, error } = await adminClient().rpc(name, args, { get: true });
  if (error) throw new Error(`${name} failed: ${error.code}`);
  return data as T;
}

export const look = (owner: Owner, { marks, rehearsals, thread, turn, from, seen, run }: Question) =>
  ask<Look>("look", {
    p_owner_id: owner.id,
    p_marks: marks,
    p_tests: owner.email === e2e.email,
    p_rehearsals: rehearsals,
    p_thread_id: thread,
    p_turn: turn,
    p_from: from,
    p_seen: seen,
    p_run_id: run,
  });

export const threadsMark = (ownerId: string, rehearsals = false) => ask<string>("threads_mark", { p_owner_id: ownerId, p_rehearsals: rehearsals });

export const runsMark = (owner: Owner) => ask<string>("runs_mark", { p_owner_id: owner.id, p_tests: owner.email === e2e.email });
