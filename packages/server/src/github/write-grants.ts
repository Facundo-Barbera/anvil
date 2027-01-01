import "server-only";
import { databaseError } from "../passing";
import { activeRecipes } from "../recipes/runs";
import { adminClient } from "../supabase/admin";
import type { BotIdentity } from "../tokens/authenticate";
import { RepositoryError } from "@anvil/protocol";
import type { WriteLog } from "./write-access";

export type WriteGrant = {
  id: string;
  project_id: string;
  client_id: string;
  granted_at: string;
  expires_at: string | null;
};

export const unexpired = ({ expires_at }: Pick<WriteGrant, "expires_at">) =>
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
  async start(threadId, branch, commit) {
    const { data, error } = await adminClient().rpc("start_repository_write", {
      p_thread_id: threadId,
      p_branch: branch,
      p_commit: commit,
    });
    if (error?.message === "write_not_granted") {
      throw new RepositoryError(
        "write_not_granted",
        "This bot has no write access to the project now, so nothing was pushed. Only the owner can turn it on",
      );
    }
    if (error) throw databaseError("Recording the write", error);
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
