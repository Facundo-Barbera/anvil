import "server-only";
import { activeRecipes } from "@/lib/recipes/runs";
import { adminClient } from "@/lib/supabase/admin";
import { serverClient } from "@/lib/supabase/server";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { RepositoryError } from "@anvil/protocol";
import type { WriteLog } from "./write-access";

export type WriteGrant = {
  id: string;
  project_id: string;
  client_id: string;
  granted_at: string;
  expires_at: string | null;
};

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

export async function projectAccess(bot: BotIdentity) {
  const admin = adminClient();
  let visible = admin.from("projects").select("id, name, repository, deliver_to_default").eq("owner_id", bot.ownerId).is("access_lost_at", null);
  if (bot.projectIds) visible = visible.in("id", bot.projectIds);
  const [projects, grants] = await Promise.all([
    visible
      .order("name")
      .returns<{ id: string; name: string; repository: string | null; deliver_to_default: boolean }[]>(),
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
  const recipes = await activeRecipes((projects.data ?? []).map(({ id }) => id));
  return (projects.data ?? []).map(({ id, name, repository, deliver_to_default }) => {
    const grant = active.find(({ project_id }) => project_id === id);
    return {
      project: name,
      repository,
      write_access: grant !== undefined,
      write_access_until: grant?.expires_at ?? null,
      deliver_to_default,
      recipes: recipes.filter(({ project_id }) => project_id === id).map(({ recipe, inputs }) => ({ recipe, inputs })),
    };
  });
}

export const writeLog: WriteLog = {
  async start(threadId, branch) {
    const admin = adminClient();
    const thread = await admin.from("threads").select("owner_id").eq("id", threadId).single<{ owner_id: string }>();
    if (thread.error) throw new Error(`Loading the thread failed: ${thread.error.code}`);
    const owner = await admin.auth.admin.getUserById(thread.data.owner_id);
    if (owner.error) throw new Error(`Loading the owner failed: ${owner.error.code}`);
    const { data, error } = await admin.rpc("start_repository_write", {
      p_owner: owner.data.user.email?.toLowerCase(),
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

  async finish(writeId, { branch, pullRequestUrl }) {
    const { error } = await adminClient().rpc("finish_repository_write", {
      p_write_id: writeId,
      p_pull_request_url: pullRequestUrl,
      p_branch: branch,
    });
    if (error) throw new Error(`Recording the published write failed: ${error.code}`);
  },
};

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

export async function setDeliverToDefault(projectId: string, allowed: boolean): Promise<GrantWriteError | null> {
  const { error } = await (await serverClient()).rpc("set_deliver_to_default", {
    target_project: projectId,
    allowed,
  });
  if (!error) return null;

  const known = grantErrors.find((code) => code === error.message);
  if (known) return known;
  throw new Error(`Pushing to the default branch could not be changed: ${error.code}`);
}

export async function revokeWrite(grantId: string): Promise<boolean> {
  const { data, error } = await (await serverClient()).rpc("revoke_repository_write", {
    target_grant: grantId,
  });
  if (error) throw new Error(`Write access could not be revoked: ${error.code}`);
  return data === true;
}
