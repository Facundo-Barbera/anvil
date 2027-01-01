import "server-only";
import { call } from "../database/client";
import { RepositoryError } from "@anvil/protocol";
import { passingReason } from "../passing";
import type { RepositoryAccess } from "./service";

// Asks GitHub again about the projects that were not asked about for 15 minutes. What it says is kept by asPerson.
export async function checkAccess(repositories: RepositoryAccess | null) {
  if (!repositories) return;
  const due = await call<{ person: string; repository: string }[]>("take_access_checks", {});
  await Promise.all(
    due.map(async ({ person, repository }) => {
      try {
        await repositories.check(person, repository);
      } catch (error) {
        // A loss is an answer, and who has to sign in again learns it from what they do.
        if (error instanceof RepositoryError && error.code !== "internal" && !passingReason(error)) return;
        console.error("The access to a repository could not be checked", error instanceof Error ? error.message : "unknown");
      }
    }),
  );
}
