import "server-only";
import { call, rows } from "../database/client";
import { nothing, sql } from "../database/sql";
import { refusalOf } from "../passing";
import { activeRecipes } from "../recipes/runs";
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

export const hasWriteGrant = async (projectId: string, clientId: string) =>
  (await call("active_write_grant", { p_project_id: projectId, p_client_id: clientId }, "Checking the write access")) !== null;

export async function projectAccess(bot: BotIdentity) {
  const [projects, grants] = await Promise.all([
    rows<{ id: string; name: string; repository: string | null; deliver_to_default: boolean }>("Loading the projects", sql`
      select id, name, repository, deliver_to_default from projects
      where owner_id = ${bot.ownerId} and access_lost_at is null ${bot.projectIds ? sql`and id = any(${bot.projectIds})` : nothing} order by name`),
    rows<Pick<WriteGrant, "project_id" | "expires_at">>("Loading the write access", sql`
      select project_id, expires_at from repository_write_grants where client_id = ${bot.id} and revoked_at is null`),
  ]);

  const active = grants.filter(unexpired);
  const recipes = await activeRecipes(projects.map(({ id }) => id));
  return projects.map(({ id, name, repository, deliver_to_default }) => {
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
  start: (threadId, branch, commit) =>
    call<number>("start_repository_write", { p_thread_id: threadId, p_branch: branch, p_commit: commit }, "Recording the write").catch((error) => {
      if (refusalOf(error).rule !== "write_not_granted") throw error;
      throw new RepositoryError(
        "write_not_granted",
        "This bot has no write access to the project now, so nothing was pushed. Only the owner can turn it on",
      );
    }),

  finish: (writeId, { branch, pullRequestUrl }) =>
    call("finish_repository_write", { p_write_id: writeId, p_pull_request_url: pullRequestUrl, p_branch: branch }, "Recording the published write"),
};
