"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { launchMachine, OwnerError, stopMachine } from "@/lib/machines/owner";
import { requireAccess } from "@/lib/session";
import { ThreadError } from "@/lib/threads/core";
import { threadCore } from "@/lib/threads/server";
import type { ActionResult } from "../action-dialog";

const newThread = z.object({
  prompt: z.string().trim().min(1).max(100_000),
  project_id: z.union([z.uuid(), z.literal("").transform(() => undefined)]),
  access: z.enum(["none", "read", "write"]),
  ask_first: z.literal("on").optional(),
});

async function perform(work: () => Promise<unknown>): Promise<ActionResult> {
  await requireAccess("passkey");
  try {
    await work();
  } catch (error) {
    if (error instanceof OwnerError) return { error: error.message };
    if (error instanceof ThreadError && error.code !== "internal") {
      return { error: "This thread changed. Reload the page." };
    }
    console.error("A thread action failed", error instanceof Error ? error.message : "unknown");
    return { error: "This did not finish. Reload the page to see the current state." };
  }
  revalidatePath("/threads", "layout");
  return {};
}

export async function startThread(form: FormData) {
  return perform(async () => {
    const input = newThread.safeParse(Object.fromEntries(form));
    if (!input.success) throw new OwnerError("Write what you want, in up to 100,000 characters.");
    const { ask_first, ...task } = input.data;
    await launchMachine({
      ...task,
      ask_first: ask_first === "on",
      delivery: task.access === "write" ? {} : undefined,
    });
  });
}

export async function stopThread(threadId: string) {
  return perform(() => stopMachine(threadId));
}

export async function cancelThread(threadId: string, form: FormData) {
  return perform(() =>
    threadCore().transition(
      threadId,
      { action: "cancel", reason: String(form.get("reason") ?? "").trim().slice(0, 2000) || undefined },
      { kind: "owner" },
    ),
  );
}
