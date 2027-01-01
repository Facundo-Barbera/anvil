import { z } from "zod";
import { answer } from "@anvil/server/http";
import { wake } from "@anvil/server/later";
import { answerRun, cancelRun, getRun } from "@/lib/recipes/view";
import { requireAccess } from "@/lib/session";
import { perform } from "@/lib/threads/requests";
import { withTimes } from "@anvil/server/timing";

export const maxDuration = 300;

type Context = RouteContext<"/api/recipes/[id]">;

export const GET = (_: Request, { params }: Context) =>
  withTimes(async () => {
    const run = await getRun(await requireAccess("passkey"), (await params).id);
    return run ? answer(run) : answer({ code: "not_found" }, 404);
  });

const change = z.discriminatedUnion("action", [
  z.object({ action: z.literal("answer"), wait: z.string(), choice: z.string(), note: z.string().trim().optional(), shown: z.string().optional() }),
  z.object({ action: z.literal("cancel") }),
]);

export async function POST(request: Request, { params }: Context) {
  const { id } = await params;
  return perform(request, change, async (owner, input) => {
    await (input.action === "answer" ? answerRun(owner, id, input) : cancelRun(owner, id));
    wake({ kind: "recipes" });
  });
}
