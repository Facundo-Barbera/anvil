import type { ProxyPermission } from "./github-proxy.js";

export type RepositoryErrorCode =
  | "not_found"
  | "invalid_input"
  | "invalid_state"
  | "access_not_allowed"
  | "write_not_granted"
  | "repository_not_installed"
  // GitHub says that the person cannot reach the repository any more.
  | "access_lost"
  | "sign_in_again"
  // Only between the publisher and the website, which renews the token and asks again.
  | "token_expired"
  | "branch_not_allowed"
  | "push_rejected"
  // GitHub, or something on the way to it, could not answer now. The same question can work later.
  | "unavailable"
  | "internal";

type GitHubAnswer = { status: number; headers: Pick<Headers, "get">; message?: string };

// An outage or a limit, and no answer to what was asked.
export const isUnavailable = ({ status, headers, message = "" }: GitHubAnswer) =>
  status >= 500 || status === 429 || headers.get("retry-after") !== null || headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(message);

type OfService = { code?: unknown; cause?: { code?: unknown }; $fault?: string; $metadata?: { httpStatusCode?: number } };

// What kept AWS, or a connection to any service, from an answer now. Null for an error that would only come again.
export function outageOf(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const { code, cause, $fault, $metadata } = error as OfService;
  const ofConnection = String(code ?? cause?.code ?? "");
  const status = $metadata?.httpStatusCode ?? 0;
  const passes = $fault === "server" || status === 429 || status >= 500 || /Throttl|TooManyRequests|^TimeoutError$/.test(error.name) ||
    /^(ECONN[A-Z]+|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|EHOSTUNREACH|ENETUNREACH|UND_ERR_\w+)$/.test(ofConnection);
  return passes ? ofConnection || error.name : null;
}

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
  // The default branch moved and the commits conflict with it, in these files.
  code?: "rebase_conflict";
  message?: string;
  files?: string[];
}

export type AvailableRepository = { id: number; repository: string; private: boolean };

// The addresses that GitHub verified, the main one first. Null when GitHub does not show them.
export type GitHubUser = { id: number; login: string; emails: string[] | null };

// What anvil knows about a person and decides nothing by itself. The website adds it to every request.
export type Standing = {
  // The GitHub accounts they may use until they sign in with GitHub. Empty from then on.
  legacyAccounts: string[];
  // Has no GitHub account, and reaches only the repository of anvil.
  isTest: boolean;
  // Of the repository that the request is about, once anvil has looked it up.
  repositoryId: number | null;
  rehearsesLoss: boolean;
};

// For whom the publisher acts: the person whose work it is, or the release of anvil, which only tags anvil itself.
export type Caller = { person: string; standing?: Standing } | { system: "release" };

export interface PublishRequest {
  action: "publish";
  caller: Caller;
  repository: string;
  commit: string;
  branch: string;
  bundleUrl: string;
  pullRequest: { title: string; body: string; base?: string; draft: boolean } | null;
  // Set only when the owner lets the project's threads push to its default branch. After a conflict the commits go to
  // the fallback branch, or nowhere without one.
  toDefault: { fallbackBranch: string | null } | null;
}

// One change to a repository that is not a push of saved commits. Every kind can be repeated safely.
export type RepositoryChange =
  | { kind: "create-branch"; branch: string; commit: string }
  | { kind: "merge-into-branch"; branch: string; commit: string }
  | { kind: "forward-branch"; branch: string; commit: string }
  | { kind: "delete-branch"; branch: string }
  | { kind: "open-pull-request"; branch: string; base: string; title: string; body: string }
  | { kind: "close-pull-request"; number: number }
  | { kind: "merge-pull-request"; number: number; commit: string };

// refused says why GitHub could not do it now: a conflict, or a branch that moved.
export type RepositoryChanged = { commit: string | null; pullRequestUrl: string | null; refused: string | null };

export type ActionRequest =
  | { action: "change"; caller: Caller; repository: string; toDefault: boolean; change: RepositoryChange }
  | { action: "create-tag"; caller: Caller; repository: string; tag: string; commit: string }
  | { action: "list-repositories"; caller: Caller }
  | { action: "check-access"; caller: Caller; repository: string }
  // Null while the client secret of the App is not in AWS.
  | { action: "sign-in-client" }
  | { action: "exchange-code"; code: string; verifier: string; redirectUri: string }
  | { action: "keep-tokens"; caller: Caller; sealed: string }
  | { action: "renew-tokens"; caller: Caller }
  | { action: "read-token"; caller: Caller; repository: string; pullRequests?: boolean }
  | { action: "proxy-token"; caller: Caller; repository: string; permission: ProxyPermission }
  | PublishRequest;

export type ActionResponse<T> =
  | { ok: true; result: T }
  | { ok: false; code: RepositoryErrorCode; message: string };
