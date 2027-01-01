import "server-only";
import type { StoredSetup, ThreadPart } from "@anvil/protocol";
import type { Owner } from "@/lib/session";
import { adminClient } from "@anvil/server/supabase/admin";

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

// The mark goes with what it stands for. It has to be read before that, so that a change in between is only loaded twice.
export const MARK = "x-anvil-mark";

async function ask<T>(name: string, args: Record<string, unknown>) {
  const { data, error } = await adminClient().rpc(name, args, { get: true });
  if (error) throw new Error(`${name} failed: ${error.code}`);
  return data as T;
}

export const threadsMark = (ownerId: string, rehearsals = false) => ask<string>("threads_mark", { p_owner_id: ownerId, p_rehearsals: rehearsals });

export const runsMark = (owner: Owner) => ask<string>("runs_mark", { p_owner_id: owner.id, p_tests: owner.isTest });
