"use server";

import { revalidatePath } from "next/cache";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";
import { createToken } from "@/lib/tokens/token";

export type FormState = { error?: string };
export type IssueResult = { token: string; expiresAt: string } | { error: string };

const UNAVAILABLE = "anvil could not save that. Check the server log.";

function insertError(kind: string, code: string): FormState {
  if (code === "23505") return { error: `A ${kind} with that name already exists.` };
  if (code === "23514") return { error: "That name or repository is not valid." };
  console.error(`Adding a ${kind} failed`, code);
  return { error: UNAVAILABLE };
}

export async function addProject(_: FormState, form: FormData): Promise<FormState> {
  await requireAccess("passkey");
  const supabase = await serverClient();
  const { error } = await supabase.from("projects").insert({
    name: String(form.get("name") ?? "").trim(),
    repository: String(form.get("repository") ?? "").trim() || null,
  });
  if (error) return insertError("project", error.code);
  revalidatePath("/settings");
  return {};
}

export async function addBot(_: FormState, form: FormData): Promise<FormState> {
  await requireAccess("passkey");
  const supabase = await serverClient();
  const { error } = await supabase
    .from("clients")
    .insert({ name: String(form.get("name") ?? "").trim() });
  if (error) return insertError("bot", error.code);
  revalidatePath("/settings");
  return {};
}

export async function issueToken(clientId: string): Promise<IssueResult> {
  await requireAccess("passkey");
  const supabase = await serverClient();
  const { token, hash, hint } = createToken();
  const { data, error } = await supabase.rpc("issue_client_token", {
    target_client: clientId,
    new_hash: hash,
    new_hint: hint,
  });
  if (error) {
    if (error.message === "passkey_required") {
      return { error: "Issuing a token needs a passkey check from the last 5 minutes. Try again." };
    }
    console.error("Issuing a token failed", error.code);
    return { error: UNAVAILABLE };
  }
  revalidatePath("/settings");
  return { token, expiresAt: data as string };
}

export async function revokeToken(clientId: string): Promise<FormState> {
  await requireAccess("passkey");
  const supabase = await serverClient();
  const { error } = await supabase.rpc("revoke_client_token", { target_client: clientId });
  if (error) {
    console.error("Revoking a token failed", error.code);
    return { error: "The token was not revoked. Check the server log." };
  }
  revalidatePath("/settings");
  return {};
}
