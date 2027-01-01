import { AGENT_MODEL, agents } from "@anvil/protocol";
import { z } from "zod";
import { answer } from "@/lib/http";
import { MARK, runsMark } from "@/lib/look";
import { recipesChanged } from "@/lib/recipes/advance";
import { listRuns, startForPerson, turn } from "@/lib/recipes/view";
import { requireAccess } from "@/lib/session";
import { perform, wantedModel } from "@/lib/threads/requests";
import { withTimes } from "@/lib/timing";

// A start also moves the run on, and that can take as long as GitHub does.
export const maxDuration = 300;

export const GET = () => withTimes(async () => {
    const owner = await requireAccess("passkey");
    const mark = await runsMark(owner);
    return answer(await listRuns(owner), 200, { [MARK]: mark });
  });

const about = { projectId: z.uuid(), recipe: z.string() };
const change = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), id: z.string().regex(/^run_[0-9a-f]{32}$/), ...about, inputs: z.record(z.string(), z.unknown()), claudeAccountId: z.uuid().optional(), agent: z.enum(agents).optional(), agent_model: z.string().regex(AGENT_MODEL).optional(), ...wantedModel }),
  z.object({ action: z.literal("turn"), ...about, on: z.boolean() }),
]);

export const POST = (request: Request) =>
  perform(request, change, async (owner, input) => {
    if (input.action === "turn") return turn(owner, input.projectId, input.recipe, input.on);
    await startForPerson(owner, input);
    recipesChanged();
  });
