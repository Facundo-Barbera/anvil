"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isRefusal } from "@/lib/cognito/pool";
import { deletePasskey, listPasskeys } from "@/lib/cognito/sign-in";
import { requireAccess } from "@/lib/session";

export async function removePasskey(form: FormData) {
  const { id } = await requireAccess("code", "passkey");
  try {
    const wanted = form.get("id");
    // One that another window removed is gone already.
    if ((await listPasskeys()).some((passkey) => passkey.id === wanted)) await deletePasskey(id, String(wanted));
  } catch (error) {
    if (!isRefusal(error)) throw error;
    redirect("/sign-in");
  }
  revalidatePath("/passkey");
}
