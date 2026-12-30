"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { serverClient } from "@/lib/supabase/server";

export async function signOut() {
  const supabase = await serverClient();
  await supabase.auth.signOut({ scope: "local" });
  redirect("/sign-in");
}

export async function setTheme(form: FormData) {
  const store = await cookies();
  const theme = form.get("theme");
  if (theme === "dark" || theme === "light") store.set("theme", theme, { maxAge: 31_536_000, sameSite: "lax", secure: true });
  else store.delete("theme");
  revalidatePath("/", "layout");
}
