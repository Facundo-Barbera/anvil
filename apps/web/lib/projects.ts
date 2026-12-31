import "server-only";
import { RepositoryError, type AvailableRepository } from "@anvil/protocol";
import { GITHUB_APP_URL } from "@/lib/mcp/links";
import { connection } from "@/lib/router/server";
import { adminClient } from "@/lib/supabase/admin";

type Registered = { id: string; name: string; repository: string; deliver_to_default: boolean };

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

async function registered(ownerId: string) {
  const { data, error } = await adminClient()
    .from("projects")
    .select("id, name, repository, deliver_to_default")
    .eq("owner_id", ownerId)
    .not("repository", "is", null)
    .returns<Registered[]>();
  if (error) throw new Error(`Loading the projects failed: ${error.code}`);
  return (repository: string) => data.find((project) => project.repository.toLowerCase() === repository.toLowerCase());
}

export async function availableRepositories(ownerId: string) {
  const [repositories, projectOf] = await Promise.all([visible(ownerId), registered(ownerId)]);
  return repositories.map((item) => ({ ...item, project: projectOf(item.repository)?.name ?? null }));
}

const nameFor = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "")
    .slice(0, 63);

export async function registerProject(ownerId: string, repository: string): Promise<Registered> {
  const [repositories, projectOf] = await Promise.all([visible(ownerId), registered(ownerId)]);
  const known = projectOf(repository);
  if (known) return known;
  const found = repositories.find((item) => item.repository.toLowerCase() === repository.toLowerCase());
  if (!found) throw new ProjectError(`anvil cannot use ${repository}. Its account must be one the owner allows, and the GitHub App needs access to it: ${GITHUB_APP_URL}`);

  for (const name of [nameFor(found.repository.split("/")[1]), nameFor(found.repository)]) {
    const { data, error } = await adminClient()
      .from("projects")
      .insert({ owner_id: ownerId, name, repository: found.repository })
      .select("id, name, repository, deliver_to_default")
      .single<Registered>();
    if (!error) return data;
    if (error.code !== "23505") throw new Error(`Registering the project failed: ${error.code}`);
  }
  throw new ProjectError("A project with that name already exists.");
}
