import { RepositoryError } from "@anvil/protocol";

// About this moment and not about what was asked: the same question can work later.
export class PassingError extends Error {}

// Lost connections, conflicts between transactions, no resources, a statement that was canceled, a lock that did not
// come, and an API without a connection to the database.
const PASSING_IN_DATABASE = /^(08|40|53|57)|^55P03$|^PGRST00\d$/;
// The publisher only has words for these.
const PASSING_AT_GITHUB = /^GitHub (answered|gave no user token:) (429|5\d\d)\b|rate limit|^The GitHub action failed$/i;
const PASSING_PUSH = /returned error: (408|429|5\d\d)|HTTP (408|429|5\d\d)|Could not resolve host|Failed to connect|Connection (timed out|reset)|Internal Server Error/i;

// Without a code the answer is not from the database: it came too late, or from what stands before it.
export function databaseError(what: string, { code }: { code?: string }) {
  if (!code) return new PassingError(`${what} failed: the database did not answer`);
  const message = `${what} failed: ${code}`;
  return PASSING_IN_DATABASE.test(code) ? new PassingError(message) : new Error(message);
}

type OfService = { code?: unknown; cause?: { code?: unknown }; $fault?: string; $metadata?: { httpStatusCode?: number } };

// Of a connection that failed.
const codeOf = ({ code, cause }: OfService) => String(code ?? cause?.code ?? "");

// AWS, or the way to it.
function passesAtService(error: Error) {
  const { $fault, $metadata } = error as OfService;
  const status = $metadata?.httpStatusCode ?? 0;
  return $fault === "server" || status === 429 || status >= 500 || /Throttl|TooManyRequests|^TimeoutError$/.test(error.name) ||
    /^(ECONN[A-Z]+|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_\w+)$/.test(codeOf(error as OfService));
}

// Why it did not work now, or null for a failure that would only come again.
export function passingReason(error: unknown): string | null {
  if (error instanceof PassingError) return error.message;
  if (error instanceof RepositoryError) {
    const passes =
      error.code === "token_expired" ||
      (error.code === "internal" && PASSING_AT_GITHUB.test(error.message)) ||
      (error.code === "push_rejected" && PASSING_PUSH.test(error.message));
    return passes ? error.message : null;
  }
  if (!(error instanceof Error) || !passesAtService(error)) return null;
  return `A service that anvil needs did not answer: ${codeOf(error as OfService) || error.name}`;
}
