import "server-only";
import type { Named } from "@/lib/contracts/pr7";
import { adminClient } from "@/lib/supabase/admin";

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

export async function listDelegations(): Promise<Delegation[]> {
  const { data, error } = await adminClient()
    .from("delegations")
    .select("id, project_id, project_name, client_id, client_name, created_at, expires_at, revoked_at")
    .order("created_at", { ascending: false });
  if (error) throw new Error(`Delegations could not be loaded: ${error.code}`);
  return data;
}

export async function hasActiveDelegation(projectId: string, clientId: string): Promise<boolean> {
  const { data, error } = await adminClient().rpc("active_delegation", {
    p_project_id: projectId,
    p_client_id: clientId,
  });
  if (error) throw new Error(`Delegation check failed: ${error.code}`);
  return data !== null;
}

const createErrors = ["passkey_not_fresh", "already_delegated", "invalid_input"] as const;
export type CreateDelegationError = (typeof createErrors)[number];

export async function createDelegation(input: {
  owner: string;
  project: Named;
  bot: Named;
  expiresAt: Date | null;
  passkeyAt: Date | null;
}): Promise<CreateDelegationError | null> {
  const { error } = await adminClient().rpc("create_delegation", {
    p_owner: input.owner,
    p_project_id: input.project.id,
    p_project_name: input.project.name,
    p_client_id: input.bot.id,
    p_client_name: input.bot.name,
    p_expires_at: input.expiresAt?.toISOString() ?? null,
    p_passkey_at: input.passkeyAt?.toISOString() ?? null,
  });
  if (!error) return null;

  const known = createErrors.find((code) => code === error.message);
  if (known) return known;
  throw new Error(`Delegation could not be created: ${error.code}`);
}

export async function revokeDelegation(owner: string, id: string): Promise<boolean> {
  const { data, error } = await adminClient().rpc("revoke_delegation", {
    p_owner: owner,
    p_delegation_id: id,
  });
  if (error) throw new Error(`Delegation could not be revoked: ${error.code}`);
  return data === true;
}
