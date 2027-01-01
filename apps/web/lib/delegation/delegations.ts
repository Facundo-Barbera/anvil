import "server-only";
import { call, rows } from "@anvil/server/database/client";
import { sql } from "@anvil/server/database/sql";
import { refusalOf } from "@anvil/server/passing";
import type { Named } from "@anvil/server/threads/types";

export type Delegation = {
  id: string;
  project_id: string;
  project_name: string;
  client_id: string;
  client_name: string;
  created_at: string;
  expires_at: string | null;
  revoked_at: string | null;
};

export type DelegationStatus = "active" | "expired" | "revoked";

export function delegationStatus({ expires_at, revoked_at }: Delegation): DelegationStatus {
  if (revoked_at) return "revoked";
  return expires_at && Date.parse(expires_at) <= Date.now() ? "expired" : "active";
}

export const listDelegations = (owner: string) =>
  rows<Delegation>("Loading the delegations", sql`
    select id, project_id, project_name, client_id, client_name, created_at, expires_at, revoked_at from delegations where granted_by = ${owner} order by created_at desc`);

const createErrors = ["passkey_not_fresh", "already_delegated", "invalid_input", "not_found"] as const;
export type CreateDelegationError = (typeof createErrors)[number];

export async function createDelegation(input: {
  owner: string;
  project: Named;
  bot: Named;
  expiresAt: Date | null;
  passkeyAt: Date | null;
}): Promise<CreateDelegationError | null> {
  return call("create_delegation", {
    p_owner: input.owner,
    p_project_id: input.project.id,
    p_project_name: input.project.name,
    p_client_id: input.bot.id,
    p_client_name: input.bot.name,
    p_expires_at: input.expiresAt?.toISOString() ?? null,
    p_passkey_at: input.passkeyAt?.toISOString() ?? null,
  }, "Creating the delegation").then(
    () => null,
    (error) => {
      const known = createErrors.find((code) => code === refusalOf(error).rule);
      if (known) return known;
      throw error;
    },
  );
}

// The database only finds one that this person gave.
export const revokeDelegation = (owner: string, id: string) =>
  call<boolean>("revoke_delegation", { p_owner: owner, p_delegation_id: id }, "Revoking the delegation");
