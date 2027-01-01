import "server-only";
import type { StoredSetup, ThreadPart } from "@anvil/protocol";
import { z } from "zod";
import { call, row } from "@anvil/server/database/client";
import { sql } from "@anvil/server/database/sql";
import type { Owner } from "@/lib/session";

// Each mark is another one as soon as what it stands for would look different. See the migration look.
// An open page asks for them itself, see app/(app)/look.ts.
export type Look = {
  threads?: string;
  runs?: string;
  view?: string | null;
  run?: string | null;
  // The turn of the thread that is open, and what is new in it.
  version?: number;
  seen?: string;
  parts?: ThreadPart[];
  // While the machine of that turn starts.
  setup?: StoredSetup;
};

// What an open page asks, as the address of the question has it.
export const asked = z.object({
  marks: z.stringbool().optional(),
  rehearsals: z.stringbool().optional(),
  thread: z.string().max(100).optional(),
  turn: z.coerce.number().int().optional(),
  from: z.coerce.number().int().optional(),
  seen: z.string().max(100).optional(),
  run: z.string().max(100).optional(),
});
export type Asked = z.output<typeof asked>;

// One question for everything that an open page shows, and it says that somebody looks: then the machines are looked at too.
export const lookFor = async ({ id, isTest }: Owner, { marks = false, rehearsals = false, thread, turn, from, seen, run }: Asked) =>
  (await row<{ answer: Look }>("Looking", sql`
    with looks as (
      update people set looked_at = clock_timestamp()
      where user_id = ${id} and (looked_at is null or looked_at < clock_timestamp() - interval '1 minute')
    )
    select public.look(p_owner_id => ${id}, p_marks => ${marks}, p_tests => ${isTest}, p_rehearsals => ${rehearsals}, p_thread_id => ${thread ?? null},
      p_turn => ${turn ?? null}, p_from => ${from ?? 0}, p_seen => ${seen ?? null}, p_run_id => ${run ?? null}) as answer`))!.answer;

// The mark goes with what it stands for. It has to be read before that, so that a change in between is only loaded twice.
export const MARK = "x-anvil-mark";

export const threadsMark = (ownerId: string, rehearsals = false) => call<string>("threads_mark", { p_owner_id: ownerId, p_rehearsals: rehearsals });

export const runsMark = (owner: Owner) => call<string>("runs_mark", { p_owner_id: owner.id, p_tests: owner.isTest });
