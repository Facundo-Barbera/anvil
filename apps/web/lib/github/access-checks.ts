import "server-only";
import { RepositoryError } from "@anvil/protocol";
import { passingReason } from "@/lib/passing";
import { adminClient } from "@/lib/supabase/admin";
import type { RepositoryAccess } from "./service";

// Asks GitHub again about the projects that were not asked about for 15 minutes. What it says is kept by asPerson.
export async function checkAccess(repositories: RepositoryAccess | null) {
  if (!repositories) return;
  const { data, error } = await adminClient().rpc("take_access_checks");
  if (error) throw new Error(`take_access_checks failed: ${error.code}`);
  await Promise.all(
    (data as { person: string; repository: string }[]).map(async ({ person, repository }) => {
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
