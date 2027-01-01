import { z } from "zod";
import { savePlan } from "@/lib/plans/edit";
import { wake } from "@anvil/server/later";
import { perform } from "@/lib/threads/requests";

const writing = z.object({
  id: z.string().regex(/^thr_[0-9a-f]{32}$/),
  base: z.int().positive().nullable(),
  projectId: z.uuid().nullable(),
  plan: z.record(z.string(), z.unknown()),
});

export const POST = (request: Request) =>
  perform(request, writing, async (owner, input) => {
    const saved = await savePlan(owner, input);
    // It tells the bot of the thread, and lets go of a machine whose work this version stopped.
    if ("version" in saved) wake({ kind: "threads" });
    return saved;
  });
