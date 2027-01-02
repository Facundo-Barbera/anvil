"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isRefusal } from "@/lib/cognito/pool";
import { deletePasskey, listPasskeys } from "@/lib/cognito/sign-in";
import { POOL } from "@/lib/cognito/switch";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";

export async function removePasskey(form: FormData) {
  const { id } = await requireAccess("code", "passkey");
  if (POOL) {
    try {
      const wanted = form.get("id");
      // One that another window removed is gone already.
      if ((await listPasskeys()).some((passkey) => passkey.id === wanted)) await deletePasskey(id, String(wanted));
    } catch (error) {
      if (!isRefusal(error)) throw error;
      redirect("/sign-in");
    }
    return revalidatePath("/passkey");
  }
  const { passkey } = (await serverClient()).auth;

  const { data, error } = await passkey.list();
  if (error) throw new Error("Passkeys could not be loaded");

  const target = data.find((one) => one.id === form.get("id"));
  if (target && data.length > 1) {
    const { error: failure } = await passkey.delete({ passkeyId: target.id });
    if (failure) throw new Error("The passkey could not be removed");
  }

  revalidatePath("/passkey");
}
