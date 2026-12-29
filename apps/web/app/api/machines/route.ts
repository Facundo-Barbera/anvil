import { z } from "zod";
import { MachineRefused } from "@/lib/machines/control";
import {
  deleteMachine,
  dismissNotice,
  launchMachine,
  listMachines,
  OwnerError,
  showDesktop,
  stopMachine,
} from "@/lib/machines/owner";
import { ORIGIN } from "@/lib/mcp/links";
import { requireAccess } from "@/lib/session";
import { ThreadError } from "@/lib/threads/core";

export const maxDuration = 60;

const threadId = z.string().min(1).max(100);

const request = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("launch"),
    prompt: z.string().trim().min(1).max(100_000),
    title: z.string().trim().min(1).max(200).optional(),
    project_id: z.uuid().optional(),
    access: z.enum(["none", "read", "write"]).optional(),
    ask_first: z.boolean().optional(),
    model: z.enum(["sonnet", "opus"]).optional(),
    thread_id: threadId.optional(),
  }),
  z.strictObject({ action: z.literal("stop"), thread_id: threadId }),
  z.strictObject({ action: z.literal("delete"), thread_id: threadId }),
  z.strictObject({ action: z.literal("desktop"), thread_id: threadId, open: z.boolean() }),
  z.strictObject({ action: z.literal("dismiss"), notice_id: z.int().positive() }),
]);

const answer = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

async function perform(input: z.output<typeof request>) {
  switch (input.action) {
    case "launch":
      return launchMachine(input);
    case "stop":
      await stopMachine(input.thread_id);
      return { ok: true };
    case "delete":
      await deleteMachine(input.thread_id);
      return { ok: true };
    case "desktop":
      return { ok: true, connection: await showDesktop(input.thread_id, input.open) };
    case "dismiss":
      await dismissNotice(input.notice_id);
      return { ok: true };
  }
}

export async function GET() {
  await requireAccess("passkey");
  return answer(await listMachines());
}

export async function POST(incoming: Request) {
  await requireAccess("passkey");
  const origin = incoming.headers.get("origin");
  if (origin !== ORIGIN && origin !== new URL(incoming.url).origin) return answer({ code: "unauthorized" }, 403);
  const input = request.safeParse(await incoming.json().catch(() => null));
  if (!input.success) return answer({ code: "invalid_input", message: z.prettifyError(input.error) }, 400);

  try {
    return answer(await perform(input.data));
  } catch (error) {
    if (error instanceof OwnerError || error instanceof MachineRefused) return answer({ code: "invalid_state", message: error.message }, 409);
    if (error instanceof ThreadError && error.code !== "internal") return answer({ code: error.code }, 409);
    console.error("A machine action failed", error instanceof Error ? error.message : "unknown");
    return answer({ code: "internal", message: "The action failed. Try again." }, 500);
  }
}
