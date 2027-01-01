"use server";

import { revalidatePath } from "next/cache";
import { deletePasskey, listPasskeys } from "@/lib/cognito/sign-in";
import { POOL } from "@/lib/cognito/switch";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";

export async function removePasskey(form: FormData) {
  await requireAccess("code", "passkey");
  if (POOL) {
    const all = await listPasskeys();
    const target = all.find(({ id }) => id === form.get("id"));
    if (target && all.length > 1) await deletePasskey(target.id);
    return revalidatePath("/passkey");
  }
  const { passkey } = (await serverClient()).auth;

  const { data, error } = await passkey.list();
  if (error) throw new Error("Passkeys could not be loaded");

  const target = data.find(({ id }) => id === form.get("id"));
  if (target && data.length > 1) {
    const { error: failure } = await passkey.delete({ passkeyId: target.id });
    if (failure) throw new Error("The passkey could not be removed");
  }

  revalidatePath("/passkey");
}
