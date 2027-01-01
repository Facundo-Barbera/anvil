import { z } from "zod";
import { loadView } from "@/app/(app)/threads/[id]/load";
import { answer } from "@anvil/server/http";
import { changeAccount, continueThread, stopMachine } from "@/lib/machines/owner";
import { requireAccess } from "@/lib/session";
import { draft, perform } from "@/lib/threads/requests";
import { threadCore } from "@anvil/server/threads/server";
import { withTimes } from "@anvil/server/timing";

// No maxDuration here: Vercel would put this into another function than the list of threads, which every open page keeps warm.

type Context = RouteContext<"/api/threads/[id]">;

export const GET = (_: Request, { params }: Context) =>
  withTimes(async () => {
    const view = await loadView(await requireAccess("passkey"), (await params).id);
    return view ? answer(view) : answer({ code: "not_found" }, 404);
  });

// The key names the message, so that the browser knows it when it comes back and it is never stored twice.
const change = z.discriminatedUnion("action", [
  draft.extend({ action: z.literal("send"), key: z.uuid() }),
  z.object({ action: z.literal("remove"), message: z.uuid() }),
  z.object({
    action: z.literal("place"),
    place: z.strictObject({
      settled: z.boolean().optional(),
      pinned: z.boolean().optional(),
      snoozed_until: z.iso.datetime({ offset: true }).nullable().optional(),
      read: z.int().positive().optional(),
    }),
  }),
  z.object({ action: z.literal("account"), account: z.uuid() }),
  z.object({ action: z.literal("stop") }),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().optional() }),
]);

export async function POST(request: Request, { params }: Context) {
  const { id } = await params;
  return perform(request, change, async (owner, input) => {
    if (input.action === "account") return changeAccount(owner.id, id, input.account);
    if (input.action === "stop") return stopMachine(owner.id, id);
    if (input.action === "cancel") {
      return void (await threadCore().transition(id, { action: "cancel", reason: input.reason || undefined }, { kind: "owner", id: owner.id }));
    }
    if (input.action === "remove") return { answer: await threadCore().remove(id, input.message, owner.id) };
    if (input.action === "place") return void (await threadCore().place(id, input.place, { kind: "owner", id: owner.id }));
    const { message, agent, model, effort, fast, attachments, key } = input;
    return continueThread(owner.id, id, { prompt: message, agent, model, effort, fast, attachments, idempotency_key: key });
  });
}
