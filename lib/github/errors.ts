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
