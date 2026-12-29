import "server-only";
import { ownerEmail } from "@/lib/access";
import type { WriteLog } from "@/lib/contracts/pr11";
import type { Bot, ProjectAccess } from "@/lib/contracts/pr4";
import { adminClient } from "@/lib/supabase/admin";
import { serverClient } from "@/lib/supabase/server";
import { RepositoryError } from "@anvil/protocol";

export type WriteGrant = {
  id: string;
  project_id: string;
  client_id: string;
  granted_at: string;
  expires_at: string | null;
};

export type RepositoryProject = { id: string; name: string; repository: string };

const unexpired = ({ expires_at }: Pick<WriteGrant, "expires_at">) =>
  expires_at === null || Date.parse(expires_at) > Date.now();

export async function hasWriteGrant(projectId: string, clientId: string): Promise<boolean> {
  const { data, error } = await adminClient().rpc("active_write_grant", {
    p_project_id: projectId,
    p_client_id: clientId,
  });
  if (error) throw new Error(`Write access check failed: ${error.code}`);
  return data !== null;
}

export async function projectAccess(bot: Bot): Promise<ProjectAccess[]> {
  const admin = adminClient();
  const [projects, grants] = await Promise.all([
    admin
      .from("projects")
      .select("id, name, threads(id)")
      .eq("owner_id", bot.ownerId)
      .not("repository", "is", null)
      .eq("threads.client_id", bot.id)
      .limit(1, { referencedTable: "threads" })
      .order("name")
      .returns<{ id: string; name: string; threads: { id: string }[] }[]>(),
    admin
      .from("repository_write_grants")
      .select("project_id, expires_at")
      .eq("client_id", bot.id)
      .is("revoked_at", null)
      .returns<Pick<WriteGrant, "project_id" | "expires_at">[]>(),
  ]);
  const failure = projects.error ?? grants.error;
  if (failure) throw new Error(`Loading project access failed: ${failure.code}`);

  const active = (grants.data ?? []).filter(unexpired);
  return (projects.data ?? []).flatMap(({ id, name, threads }) => {
    const grant = active.find(({ project_id }) => project_id === id);
    if (!grant && !threads.length) return [];
    return { project: name, write: grant !== undefined, writeUntil: grant?.expires_at ?? null };
  });
}

export const writeLog: WriteLog = {
  async start(threadId, branch) {
    const owner = ownerEmail();
    if (!owner) throw new Error("ANVIL_OWNER_EMAIL is missing");
    const { data, error } = await adminClient().rpc("start_repository_write", {
      p_owner: owner,
      p_thread_id: threadId,
      p_branch: branch,
    });
    if (error?.message === "write_not_granted") {
      throw new RepositoryError(
        "write_not_granted",
        "This bot has no write access to the project now, so nothing was pushed. Only the owner can turn it on",
      );
    }
    if (error) throw new Error(`Recording the write failed: ${error.code}`);
    return data as number;
  },

  async finish(writeId, pullRequestUrl) {
    const { error } = await adminClient().rpc("finish_repository_write", {
      p_write_id: writeId,
      p_pull_request_url: pullRequestUrl,
    });
    if (error) throw new Error(`Recording the published write failed: ${error.code}`);
  },
};

export async function listRepositoryProjects(): Promise<RepositoryProject[]> {
  const { data, error } = await (await serverClient())
    .from("projects")
    .select("id, name, repository")
    .not("repository", "is", null)
    .order("name")
    .returns<RepositoryProject[]>();
  if (error) throw new Error(`Loading projects failed: ${error.code}`);
  return data;
}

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
