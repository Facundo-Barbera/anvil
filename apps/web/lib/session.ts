import "server-only";
import { redirect } from "next/navigation";
import { readAccess, type Access } from "./access";
import { serverClient } from "./supabase/server";

export type Owner = { id: string; email: string };

export async function requireAccess(...allowed: Access[]) {
  const supabase = await serverClient();
  const { data } = await supabase.auth.getClaims();
  const access = readAccess(data?.claims);

  if (!data || !allowed.includes(access)) redirect("/sign-in");
  return { access, id: data.claims.sub, email: String(data.claims.email).toLowerCase() };
}
