import "server-only";
import { serverClient } from "@/lib/supabase/server";
import { unexpired, type WriteGrant } from "@anvil/server/github/write-grants";

export async function listActiveWriteGrants(): Promise<WriteGrant[]> {
  const { data, error } = await (await serverClient())
    .from("repository_write_grants")
    .select("id, project_id, client_id, granted_at, expires_at")
    .is("revoked_at", null)
    .returns<WriteGrant[]>();
  if (error) throw new Error(`Write access could not be loaded: ${error.code}`);
  return data.filter(unexpired);
}

const grantErrors = [
  "passkey_required",
  "already_granted",
  "invalid_input",
  "no_repository",
  "not_found",
] as const;
export type GrantWriteError = (typeof grantErrors)[number];

export async function grantWrite(input: {
  projectId: string;
  clientId: string;
  expiresAt: Date | null;
}): Promise<GrantWriteError | null> {
  const { error } = await (await serverClient()).rpc("grant_repository_write", {
    target_project: input.projectId,
    target_client: input.clientId,
    new_expiry: input.expiresAt?.toISOString() ?? null,
  });
  if (!error) return null;

  const known = grantErrors.find((code) => code === error.message);
  if (known) return known;
  throw new Error(`Write access could not be granted: ${error.code}`);
}

export async function revokeWrite(grantId: string): Promise<boolean> {
  const { data, error } = await (await serverClient()).rpc("revoke_repository_write", {
    target_grant: grantId,
  });
  if (error) throw new Error(`Write access could not be revoked: ${error.code}`);
  return data === true;
}
