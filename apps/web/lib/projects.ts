import "server-only";
import { RepositoryError, type AvailableRepository } from "@anvil/protocol";
import { GITHUB_APP_URL } from "@/lib/mcp/links";
import { connection } from "@/lib/router/server";
import { adminClient } from "@/lib/supabase/admin";

type Registered = { id: string; name: string; repository: string; deliver_to_default: boolean; github_repository_id: number | null; access_lost_at: string | null };

export class ProjectError extends Error {}

async function visible(ownerId: string): Promise<AvailableRepository[]> {
  const repositories = connection()?.repositories;
  if (!repositories) throw new ProjectError("GitHub is not connected yet.");
  try {
    return await repositories.available(ownerId);
  } catch (error) {
    if (error instanceof RepositoryError) throw new ProjectError(error.message);
    throw error;
  }
}

const PROJECT = "id, name, repository, deliver_to_default, github_repository_id, access_lost_at";

async function registered(ownerId: string) {
  const { data, error } = await adminClient()
    .from("projects")
    .select(PROJECT)
    .eq("owner_id", ownerId)
    .not("repository", "is", null)
    .returns<Registered[]>();
  if (error) throw new Error(`Loading the projects failed: ${error.code}`);
  // Its name can have changed on GitHub since.
  return (repository: string, id?: number) =>
    data.find((project) => (id !== undefined && project.github_repository_id === id) || project.repository.toLowerCase() === repository.toLowerCase());
}

export async function availableRepositories(ownerId: string) {
  const [repositories, projectOf] = await Promise.all([visible(ownerId), registered(ownerId)]);
  return repositories.map(({ id, ...item }) => {
    const known = projectOf(item.repository, id);
    // One whose access was lost and is back can be added again.
    return { ...item, project: known && !known.access_lost_at ? known.name : null };
  });
}

const nameFor = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "")
    .slice(0, 63);

export async function registerProject(ownerId: string, repository: string): Promise<Registered> {
  const [repositories, projectOf] = await Promise.all([visible(ownerId), registered(ownerId)]);
  const found = repositories.find((item) => item.repository.toLowerCase() === repository.toLowerCase());
  const known = projectOf(repository, found?.id);
  if (known && !known.access_lost_at) return known;
  if (!found) throw new ProjectError(`anvil cannot use ${repository}. You need access to it on GitHub, and so does the GitHub App: ${GITHUB_APP_URL}`);
  if (known) {
    // The same project comes back, with its threads.
    const { error } = await adminClient().rpc("record_access", {
      p_person: ownerId, p_repository: known.repository, p_lost: false, p_repository_id: found.id, p_name: found.repository,
    });
    if (error) throw new Error(`Bringing the project back failed: ${error.code}`);
    return known;
  }

  for (const name of [nameFor(found.repository.split("/")[1]), nameFor(found.repository)]) {
    const { data, error } = await adminClient()
      .from("projects")
      .insert({ owner_id: ownerId, name, repository: found.repository, github_repository_id: found.id })
      .select(PROJECT)
      .single<Registered>();
    if (!error) return data;
    if (error.code !== "23505") throw new Error(`Registering the project failed: ${error.code}`);
  }
  throw new ProjectError("A project with that name already exists.");
}
