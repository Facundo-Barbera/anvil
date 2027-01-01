import { RepositoryError, type ActionRequest, type RepositoryChanged } from "@anvil/protocol";
import { isTemporary, type GitHubApp, type Permissions } from "./app";
import { requireBranchName } from "./publish";

type ChangeRequest = Extract<ActionRequest, { action: "change" }>;

type TagRequest = Extract<ActionRequest, { action: "create-tag" }>;

function requireCommit(commit: string) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new RepositoryError("invalid_input", "A full commit id is required");
}

export async function createTag(app: GitHubApp, { caller, repository, tag, commit }: TagRequest): Promise<RepositoryChanged> {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*$/.test(tag)) throw new RepositoryError("invalid_input", "The tag name is not valid");
  requireCommit(commit);
  // Without workflows, GitHub refuses a commit whose .github/workflows differ from the default branch.
  await app.withToken(caller, repository, { contents: "write", workflows: "write" }, (token) =>
    app.createRef(repository, token, `tags/${tag}`, commit),
  );
  return { commit, pullRequestUrl: null, refused: null };
}

export async function changeRepository(app: GitHubApp, { caller, repository, toDefault, change }: ChangeRequest): Promise<RepositoryChanged> {
  if ("branch" in change) await requireBranchName(change.branch);
  if ("commit" in change) requireCommit(change.commit);
  // No branch moves with these.
  const onlyPull = change.kind === "open-pull-request" || change.kind === "close-pull-request";
  // What it moves may touch .github/workflows, as in publish.
  const permissions: Permissions = onlyPull ? { contents: "read" } : { contents: "write", workflows: "write" };
  const closes = change.kind === "delete-branch" && isTemporary(change.branch);
  if (onlyPull || closes || change.kind === "merge-pull-request") permissions.pull_requests = "write";
  return app.withToken(caller, repository, permissions, async (token) => {
    if (!onlyPull && (!toDefault || change.kind === "delete-branch")) {
      const branch = change.kind === "merge-pull-request" ? await app.baseOf(repository, change.number, token) : change.branch;
      if (branch === (await app.defaultBranch(repository, token))) {
        throw new RepositoryError("branch_not_allowed", "The project's owner does not let anvil change its default branch");
      }
    }
    return app.change(repository, token, change);
  });
}
