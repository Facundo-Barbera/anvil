import "server-only";
import { call, rows } from "@anvil/server/database/client";
import { sql } from "@anvil/server/database/sql";
import { passkeyTime } from "@/lib/delegation/passkey-time";
import { refusalOf } from "@anvil/server/passing";
import { unexpired, type WriteGrant } from "@anvil/server/github/write-grants";

export const listActiveWriteGrants = async (ownerId: string) =>
  (await rows<WriteGrant>("Loading the write access", sql`
    select id, project_id, client_id, granted_at, expires_at from repository_write_grants where owner_id = ${ownerId} and revoked_at is null`)).filter(unexpired);

const grantErrors = [
  "passkey_required",
  "already_granted",
  "invalid_input",
  "no_repository",
  "not_found",
] as const;
export type GrantWriteError = (typeof grantErrors)[number];

export const grantWrite = async (
  ownerId: string,
  { projectId, clientId, expiresAt }: { projectId: string; clientId: string; expiresAt: Date | null },
): Promise<GrantWriteError | null> =>
  call("grant_repository_write", {
    p_owner: ownerId, p_project: projectId, p_client: clientId, p_expires_at: expiresAt?.toISOString() ?? null, p_passkey_at: (await passkeyTime())?.toISOString() ?? null,
  }, "Granting write access").then(
    () => null,
    (error) => {
      const known = grantErrors.find((code) => code === refusalOf(error).rule);
      if (known) return known;
      throw error;
    },
  );

export const revokeWrite = async (ownerId: string, grantId: string) =>
  call<boolean>("revoke_repository_write", { p_owner: ownerId, p_grant: grantId, p_passkey_at: (await passkeyTime())?.toISOString() ?? null }, "Revoking write access");
