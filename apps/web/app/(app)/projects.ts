"use server";

import { revalidatePath } from "next/cache";
import { availableRepositories, ProjectError, registerProject } from "@anvil/server/projects";
import { requireAccess, type Owner } from "@/lib/session";

type Failure = { error: string };

async function attempt<T>(work: (owner: Owner) => Promise<T>): Promise<T | Failure> {
  const owner = await requireAccess("passkey");
  try {
    return await work(owner);
  } catch (error) {
    if (error instanceof ProjectError) return { error: error.message };
    console.error("A project action failed", error instanceof Error ? error.message : "unknown");
    return { error: "GitHub could not be reached. Try again." };
  }
}

export async function listRepositories() {
  return attempt(async (owner) => ({
    repositories: await availableRepositories(owner.id),
  }));
}

export async function addProject(repository: string) {
  return attempt(async (owner) => {
    const { id } = await registerProject(owner.id, repository);
    revalidatePath("/", "layout");
    return { id };
  });
}
