import type { ThreadState } from "@/lib/threads/types";

export type ToolErrorCode =
  | "unauthorized"
  | "invalid_input"
  | "not_found"
  | "internal"
  | "project_not_found"
  | "repository_not_available"
  | "access_not_allowed"
  | "write_not_granted"
  | "webhooks_not_ready"
  | "idempotency_conflict"
  | "no_plan"
  | "version_not_found"
  | "invalid_state"
  | "stale_plan"
  | "not_delegated"
  | "own_plan"
  | "version_conflict"
  | "owner_decides"
  | "approval_pending"
  | "owned_by_recipe"
  | "claude_account_refused"
  | "not_project_admin"
  | "out_of_scope";

export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
    readonly details: { retryable?: boolean; currentState?: ThreadState; reviewUrl?: string } = {},
  ) {
    super(message);
    this.name = "ToolError";
  }
}

export function errorBody(error: unknown) {
  const { code, message, details } =
    error instanceof ToolError
      ? error
      : new ToolError("internal", "Something went wrong. Try again.", { retryable: true });

  return {
    code,
    message,
    retryable: details.retryable ?? false,
    current_state: details.currentState ?? null,
    ...(details.reviewUrl ? { review_url: details.reviewUrl } : {}),
  };
}
