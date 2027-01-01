import { agents } from "@anvil/protocol";
import { z } from "zod";
import { threads } from "@/lib/delegation/sources";
import { answer } from "@/lib/http";
import { MARK, threadsMark } from "@/lib/look";
import { launchThread } from "@/lib/machines/owner";
import { requireAccess } from "@/lib/session";
import { draft, perform } from "@/lib/threads/requests";
import { withTimes } from "@/lib/timing";

export const GET = (request: Request) =>
  withTimes(async () => {
    const { id } = await requireAccess("passkey");
    const rehearsals = new URL(request.url).searchParams.has("rehearsals");
    const mark = await threadsMark(id, rehearsals);
    return answer(await threads.list(id, rehearsals), 200, { [MARK]: mark });
  });

const start = draft.extend({ id: z.string().regex(/^thr_[0-9a-f]{32}$/), projectId: z.uuid().optional(), planFirst: z.boolean().optional(), agent: z.enum(agents).optional(), claudeAccountId: z.uuid().optional() });

export const POST = (request: Request) =>
  perform(request, start, (owner, { id, message, projectId, planFirst, claudeAccountId, ...task }) =>
    launchThread(owner.id, { ...task, prompt: message, project_id: projectId, ask_first: planFirst, claude_account_id: claudeAccountId, idempotency_key: id }),
  );
