import "server-only";
import { call, row } from "@anvil/server/database/client";
import { sql } from "@anvil/server/database/sql";
import { refusalOf } from "@anvil/server/passing";
import { availableRepositories, ProjectError } from "@anvil/server/projects";

const errors = ["passkey_required", "no_repository", "not_found"] as const;

// Whether threads may push straight to the default branch of the repository of a project, for everybody in anvil who works
// on it. So whoever changes it has to reach the repository on GitHub, and not only have a project with its name.
export async function changeRepositoryRule(ownerId: string, projectId: string, allowed: boolean, passkeyAt: Date | null) {
  const project = await row<{ repository: string | null }>("Loading the project", sql`select repository from projects where id = ${projectId} and owner_id = ${ownerId}`);
  if (!project) return "not_found";
  const repository = project.repository?.toLowerCase();
  if (!repository) return "no_repository";
  const reached = await availableRepositories(ownerId);
  if (!reached.some((item) => item.repository.toLowerCase() === repository)) throw new ProjectError("You cannot use that repository on GitHub now.");

  return call("change_repository_rule", {
    p_owner: ownerId,
    p_project_id: projectId,
    p_deliver_to_default: allowed,
    p_passkey_at: passkeyAt?.toISOString() ?? null,
  }, "Changing the rule of the repository").then(
    () => null,
    (error) => {
      const known = errors.find((code) => code === refusalOf(error).rule);
      if (known) return known;
      throw error;
    },
  );
}
