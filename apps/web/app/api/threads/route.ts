import { z } from "zod";
import { threads } from "@/lib/delegation/sources";
import { answer } from "@/lib/http";
import { launchThread } from "@/lib/machines/owner";
import { requireAccess } from "@/lib/session";
import { draft, perform } from "@/lib/threads/requests";
import { withTimes } from "@/lib/timing";

export const GET = (request: Request) =>
  withTimes(async () => {
    const { id } = await requireAccess("passkey");
    return answer(await threads.list(id, new URL(request.url).searchParams.has("rehearsals")));
  });

const start = draft.extend({ id: z.string().regex(/^thr_[0-9a-f]{32}$/), projectId: z.uuid().optional() });

export const POST = (request: Request) =>
  perform(request, start, (owner, { id, message, projectId, ...task }) =>
    launchThread(owner.id, { ...task, prompt: message, project_id: projectId, idempotency_key: id }),
  );
