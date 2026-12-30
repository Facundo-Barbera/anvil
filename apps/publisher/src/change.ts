import { RepositoryError, type ActionRequest, type RepositoryChanged } from "@anvil/protocol";
import type { GitHubApp, Permissions } from "./app";
import { requireBranchName } from "./publish";

type ChangeRequest = Extract<ActionRequest, { action: "change" }>;

export async function changeRepository(app: GitHubApp, { repository, toDefault, change }: ChangeRequest): Promise<RepositoryChanged> {
  if ("branch" in change) await requireBranchName(change.branch);
  if ("commit" in change && !/^[0-9a-f]{40}$/.test(change.commit)) {
    throw new RepositoryError("invalid_input", "A full commit id is required");
  }
  const opens = change.kind === "open-pull-request";
  // What it moves may touch .github/workflows, as in publish.
  const permissions: Permissions = opens ? { contents: "read" } : { contents: "write", workflows: "write" };
  if (opens || change.kind === "merge-pull-request") permissions.pull_requests = "write";
  return app.withToken(repository, permissions, async (token) => {
    if (!opens && (!toDefault || change.kind === "delete-branch")) {
      const branch = change.kind === "merge-pull-request" ? await app.baseOf(repository, change.number, token) : change.branch;
      if (branch === (await app.defaultBranch(repository, token))) {
        throw new RepositoryError("branch_not_allowed", "The project's owner does not let anvil change its default branch");
      }
    }
    return app.change(repository, token, change);
  });
}
