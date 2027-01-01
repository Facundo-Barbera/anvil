import "server-only";
import { availableRepositories, ProjectError } from "@anvil/server/projects";
import { adminClient } from "@anvil/server/supabase/admin";

const errors = ["passkey_required", "no_repository", "not_found"] as const;

// Whether threads may push straight to the default branch of the repository of a project, for everybody in anvil who works
// on it. So whoever changes it has to reach the repository on GitHub, and not only have a project with its name.
export async function changeRepositoryRule(ownerId: string, projectId: string, allowed: boolean, passkeyAt: Date | null) {
  const admin = adminClient();
  const project = await admin.from("projects").select("repository").eq("id", projectId).eq("owner_id", ownerId).maybeSingle<{ repository: string | null }>();
  if (project.error) throw new Error(`Loading the project failed: ${project.error.code}`);
  if (!project.data) return "not_found";
  const repository = project.data.repository?.toLowerCase();
  if (!repository) return "no_repository";
  const reached = await availableRepositories(ownerId);
  if (!reached.some((item) => item.repository.toLowerCase() === repository)) throw new ProjectError("You cannot use that repository on GitHub now.");

  const { error } = await admin.rpc("change_repository_rule", {
    p_owner: ownerId,
    p_project_id: projectId,
    p_deliver_to_default: allowed,
    p_passkey_at: passkeyAt?.toISOString() ?? null,
  });
  if (!error) return null;
  const known = errors.find((code) => code === error.message);
  if (known) return known;
  throw new Error(`The rule of the repository could not be changed: ${error.code}`);
}
