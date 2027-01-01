import "server-only";
import type { StoredSetup, ThreadPart } from "@anvil/protocol";
import { call } from "@anvil/server/database/client";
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

// The mark goes with what it stands for. It has to be read before that, so that a change in between is only loaded twice.
export const MARK = "x-anvil-mark";

export const threadsMark = (ownerId: string, rehearsals = false) => call<string>("threads_mark", { p_owner_id: ownerId, p_rehearsals: rehearsals });

export const runsMark = (owner: Owner) => call<string>("runs_mark", { p_owner_id: owner.id, p_tests: owner.isTest });
