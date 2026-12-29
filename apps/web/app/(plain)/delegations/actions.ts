"use server";

import { revalidatePath } from "next/cache";
import { ownerEmail } from "@/lib/access";
import {
  createDelegation,
  revokeDelegation,
  type CreateDelegationError,
} from "@/lib/delegation/delegations";
import { passkeyTime } from "@/lib/delegation/passkey-time";
import { directory } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";

export type DelegateResult = { done?: string; error?: string };

const messages: Record<CreateDelegationError, string> = {
  passkey_not_fresh: "Your passkey check is older than 5 minutes. Try again.",
  already_delegated: "This bot can already approve for that project. Revoke it first to change the end date.",
  invalid_input: "The end date must be in the future.",
};

export async function delegate(input: {
  botId: string;
  projectId: string;
  expiresAt: string | null;
}): Promise<DelegateResult> {
  await requireAccess("passkey");

  const expiresAt = input.expiresAt === null ? null : new Date(input.expiresAt);
  if (expiresAt && Number.isNaN(expiresAt.getTime())) return { error: messages.invalid_input };

  const owner = ownerEmail();
  try {
    if (!owner) throw new Error("ANVIL_OWNER_EMAIL is missing");
    const [bots, projects, passkeyAt] = await Promise.all([
      directory.bots(),
      directory.projects(),
      passkeyTime(),
    ]);
    const bot = bots.find(({ id }) => id === input.botId);
    const project = projects.find(({ id }) => id === input.projectId);
    if (!bot || !project) return { error: "Choose a bot and a project." };

    const failure = await createDelegation({ owner, project, bot, expiresAt, passkeyAt });
    if (failure) return { error: messages[failure] };

    revalidatePath("/delegations");
    return { done: `${bot.name} can now approve plans for ${project.name}.` };
  } catch (error) {
    console.error("Delegation failed", error instanceof Error ? error.message : "unknown");
    return { error: "The delegation was not saved. Try again." };
  }
}

export async function revoke(form: FormData) {
  await requireAccess("passkey");
  const owner = ownerEmail();
  if (!owner) throw new Error("ANVIL_OWNER_EMAIL is missing");
  await revokeDelegation(owner, String(form.get("id")));
  revalidatePath("/delegations");
}
