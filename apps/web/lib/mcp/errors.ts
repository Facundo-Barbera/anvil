import { ThreadError } from "@/lib/contracts/pr4";

export function errorBody(error: unknown) {
  const known =
    error instanceof ThreadError
      ? error
      : new ThreadError("internal", "Something went wrong. Try again.", { retryable: true });

  return {
    code: known.code,
    message: known.message,
    retryable: known.retryable,
    current_state: known.currentState,
    ...(known.reviewUrl ? { review_url: known.reviewUrl } : {}),
  };
}
