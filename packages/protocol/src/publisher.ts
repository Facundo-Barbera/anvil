export type RepositoryErrorCode =
  | "not_found"
  | "invalid_input"
  | "invalid_state"
  | "access_not_allowed"
  | "write_not_granted"
  | "repository_not_installed"
  | "branch_not_allowed"
  | "push_rejected"
  | "internal";

export class RepositoryError extends Error {
  constructor(
    readonly code: RepositoryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RepositoryError";
  }
}

export interface WorkspaceToken {
  cloneUrl: string;
  token: string;
  expiresAt: string;
}

export interface Published {
  branch: string;
  commit: string;
  pullRequestUrl: string | null;
  code?: "rebase_conflict";
  message?: string;
}

export type AvailableRepository = { repository: string; private: boolean };

export interface PublishRequest {
  action: "publish";
  repository: string;
  commit: string;
  branch: string;
  bundleUrl: string;
  pullRequest: { title: string; body: string; base?: string; draft: boolean } | null;
  // Set only when the owner lets the project's threads push to its default branch.
  toDefault: { fallbackBranch: string } | null;
}

export type ActionRequest =
  | { action: "list-repositories" }
  | { action: "read-token"; repository: string }
  | PublishRequest;

export type ActionResponse<T> =
  | { ok: true; result: T }
  | { ok: false; code: RepositoryErrorCode; message: string };
