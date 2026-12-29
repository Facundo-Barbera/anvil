"use server";

import { revalidatePath } from "next/cache";
import { availableRepositories, ProjectError, registerProject } from "@/lib/projects";
import { requireAccess } from "@/lib/session";

type Failure = { error: string };

async function attempt<T>(work: (ownerId: string) => Promise<T>): Promise<T | Failure> {
  const { id } = await requireAccess("passkey");
  try {
    return await work(id);
  } catch (error) {
    if (error instanceof ProjectError) return { error: error.message };
    console.error("A project action failed", error instanceof Error ? error.message : "unknown");
    return { error: "GitHub could not be reached. Try again." };
  }
}

export async function listRepositories() {
  return attempt(async (ownerId) => ({ repositories: await availableRepositories(ownerId) }));
}

export async function addProject(repository: string) {
  return attempt(async (ownerId) => {
    const { id } = await registerProject(ownerId, repository);
    revalidatePath("/", "layout");
    return { id };
  });
}
