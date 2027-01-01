import "server-only";
import { redirect } from "next/navigation";
import { readAccess, type Access } from "./access";
import { claimsOf } from "./claims";
import { cookieJar } from "./cookie-jar";

export type { Owner } from "@anvil/server/owner";

export async function requireAccess(...allowed: Access[]) {
  const claims = await claimsOf(await cookieJar());
  const access = readAccess(claims);

  if (!claims || !allowed.includes(access)) redirect("/sign-in");
  return { access, id: claims.sub, email: String(claims.email).toLowerCase(), isTest: claims.isTest };
}
