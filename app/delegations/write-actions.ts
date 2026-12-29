"use server";

import { revalidatePath } from "next/cache";
import { grantWrite, revokeWrite, type GrantWriteError } from "@/lib/github/write-grants";
import { requireAccess } from "@/lib/session";

const messages: Record<GrantWriteError, string> = {
  passkey_required: "Your passkey check is older than 5 minutes. Try again.",
  already_granted: "This bot already has write access to that project. Turn it off first to change the end date.",
  invalid_input: "The end date must be in the future.",
  no_repository: "That project has no repository.",
  not_found: "Choose a bot and a project.",
};

export async function grantWriteAccess(input: {
  botId: string;
  projectId: string;
  expiresAt: string | null;
}): Promise<{ error?: string }> {
  await requireAccess("passkey");

  const expiresAt = input.expiresAt === null ? null : new Date(input.expiresAt);
  if (expiresAt && Number.isNaN(expiresAt.getTime())) return { error: messages.invalid_input };

  try {
    const failure = await grantWrite({ projectId: input.projectId, clientId: input.botId, expiresAt });
    if (failure) return { error: messages[failure] };
  } catch (error) {
    console.error("Granting write access failed", error instanceof Error ? error.message : "unknown");
    return { error: "Write access was not saved. Try again." };
  }
  revalidatePath("/delegations");
  return {};
}

export async function revokeWriteAccess(form: FormData) {
  await requireAccess("passkey");
  await revokeWrite(String(form.get("id")));
  revalidatePath("/delegations");
}
