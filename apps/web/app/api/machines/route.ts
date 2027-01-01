import { z } from "zod";
import { answer, isOwnPage } from "@anvil/server/http";
import { MachineRefused } from "@anvil/server/machines/control";
import {
  deleteMachine,
  OwnerError,
  showDesktop,
  stopMachine,
  watchDesktop,
} from "@/lib/machines/owner";
import { machineReport, machineView } from "@/lib/machines/report";
import { requireAccess, type Owner } from "@/lib/session";

export const maxDuration = 60;

const threadId = z.string().min(1).max(100);

const request = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("stop"), thread_id: threadId }),
  z.strictObject({ action: z.literal("delete"), thread_id: threadId }),
  z.strictObject({ action: z.literal("desktop"), thread_id: threadId, open: z.boolean() }),
  z.strictObject({
    action: z.literal("watch"),
    thread_id: threadId,
    control: z.enum(["take", "keep", "release"]).optional(),
  }),
]);

async function perform(owner: Owner, input: z.output<typeof request>) {
  switch (input.action) {
    case "stop":
      await stopMachine(owner.id, input.thread_id);
      return { ok: true };
    case "delete":
      await deleteMachine(owner, input.thread_id);
      return { ok: true };
    case "desktop":
      return { ok: true, connection: await showDesktop(owner.id, input.thread_id, input.open) };
    case "watch":
      return { ok: true, open: await watchDesktop(owner.id, input.thread_id, input.control) };
  }
}

export async function GET(incoming: Request) {
  const owner = await requireAccess("passkey");
  const view = machineView.safeParse(Object.fromEntries(new URL(incoming.url).searchParams));
  if (!view.success) return answer({ code: "invalid_input", message: z.prettifyError(view.error) }, 400);
  return answer(await machineReport(owner.id, view.data));
}

export async function POST(incoming: Request) {
  const owner = await requireAccess("passkey");
  if (!isOwnPage(incoming)) return answer({ code: "unauthorized" }, 403);
  const input = request.safeParse(await incoming.json().catch(() => null));
  if (!input.success) return answer({ code: "invalid_input", message: z.prettifyError(input.error) }, 400);

  try {
    return answer(await perform(owner, input.data));
  } catch (error) {
    if (error instanceof OwnerError || error instanceof MachineRefused) return answer({ code: "invalid_state", message: error.message }, 409);
    console.error("A machine action failed", error instanceof Error ? error.message : "unknown");
    return answer({ code: "internal", message: "The action failed. Try again." }, 500);
  }
}
