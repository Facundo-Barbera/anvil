"use server";

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { attachment } from "@/lib/artifacts";
import { continueThread, launchThread, OwnerError, stopMachine } from "@/lib/machines/owner";
import { connection } from "@/lib/router/server";
import { requireAccess } from "@/lib/session";
import { ThreadError } from "@/lib/threads/core";
import { threadCore } from "@/lib/threads/server";
import type { ActionResult } from "../action-dialog";
import type { Draft } from "./thread-composer";

const draft: z.ZodType<Draft> = z.object({
  message: z.string().trim().min(1),
  model: z.enum(["sonnet", "opus"]),
  attachments: z.array(attachment),
});

type ThreadResult = ActionResult & { id?: string };

async function perform(work: (ownerId: string) => Promise<string | void>): Promise<ThreadResult> {
  const owner = await requireAccess("passkey");
  let id: string | void;
  try {
    id = await work(owner.id);
  } catch (error) {
    if (error instanceof OwnerError) return { error: error.message };
    if (error instanceof ThreadError && error.code === "owned_by_recipe") {
      return { error: "A recipe is using this thread. Continue it when the recipe has ended." };
    }
    if (error instanceof ThreadError && error.code !== "internal") {
      return { error: "This thread changed. Reload the page." };
    }
    console.error("A thread action failed", error instanceof Error ? error.message : "unknown");
    return { error: "This did not finish. Try again." };
  }
  return id ? { id } : {};
}

export async function prepareUploads(count: number) {
  await requireAccess("passkey");
  const store = connection()?.artifacts;
  if (!store) throw new Error("Files are not connected yet");
  return Promise.all(
    Array.from({ length: count }, async () => {
      const id = randomUUID();
      return { id, url: await store.uploadUrl(id) };
    }),
  );
}

export async function startThread({ projectId, ...input }: Draft & { projectId?: string }) {
  return perform(async (ownerId) => {
    const { message, ...task } = draft.parse(input);
    return launchThread(ownerId, { ...task, prompt: message, project_id: projectId });
  });
}

// The key names the message, so that the browser knows it when it comes back and it is never stored twice.
export async function continueWith(threadId: string, input: Draft, key: string) {
  return perform(async (ownerId) => {
    const { message, ...task } = draft.parse(input);
    await continueThread(ownerId, threadId, { ...task, prompt: message, idempotency_key: z.uuid().parse(key) });
  });
}

export async function stopThread(threadId: string) {
  return perform((ownerId) => stopMachine(ownerId, threadId));
}

export async function cancelThread(threadId: string, form: FormData) {
  return perform(async (ownerId) => {
    const reason = String(form.get("reason") ?? "").trim() || undefined;
    await threadCore().transition(threadId, { action: "cancel", reason }, { kind: "owner", id: ownerId });
  });
}
