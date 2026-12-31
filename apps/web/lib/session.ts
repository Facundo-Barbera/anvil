import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { readAccess, type Access } from "./access";
import { claimsOf } from "./claims";
import { serverClient } from "./supabase/server";

export type Owner = { id: string; email: string };

export async function requireAccess(...allowed: Access[]) {
  const claims = await claimsOf((await cookies()).getAll(), async () => (await (await serverClient()).auth.getClaims()).data?.claims);
  const access = readAccess(claims);

  if (!claims || !allowed.includes(access)) redirect("/sign-in");
  return { access, id: claims.sub, email: String(claims.email).toLowerCase() };
}
