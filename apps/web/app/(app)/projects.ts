"use server";

import { revalidatePath } from "next/cache";
import { e2e } from "@/lib/access";
import { availableRepositories, ProjectError, registerProject } from "@/lib/projects";
import { requireAccess, type Owner } from "@/lib/session";

type Failure = { error: string };

const mayUse = (owner: Owner, repository: string) => owner.email !== e2e.email || repository === e2e.repository;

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
    repositories: (await availableRepositories(owner.id)).filter(({ repository }) => mayUse(owner, repository)),
  }));
}

export async function addProject(repository: string) {
  return attempt(async (owner) => {
    if (!mayUse(owner, repository)) throw new ProjectError(`This user can only use ${e2e.repository}.`);
    const { id } = await registerProject(owner.id, repository);
    revalidatePath("/", "layout");
    return { id };
  });
}
