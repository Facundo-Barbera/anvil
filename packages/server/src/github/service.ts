import type { ThreadState } from "../threads/types";
import type { Published, RepositoryErrorCode, RepositoryGrant } from "@anvil/protocol";
import { gitHubProxy, isUnavailable, RepositoryError } from "@anvil/protocol";
import { threadUrl } from "../mcp/links";
import { effectiveAccess, type ThreadRepository } from "./policy";
import type { KeepPassing } from "./passing-files";
import { askGitHub, proxyGitHub, type Reader } from "./proxy";
import { signed } from "./signature";
import type { WriteAccess } from "./write-access";

type OfTurn = Pick<ThreadRepository, "threadId" | "stateVersion">;

export type ThreadRepositoryStore = {
  load(threadId: string): Promise<ThreadRepository | null>;
  // What an earlier try of this turn to deliver the commit already did.
  published(turn: OfTurn, commit: string): Promise<Published | null>;
  keepPublished(turn: OfTurn, commit: string, published: Published): Promise<void>;
};

export type DeliveryResult =
  | { status: "kept"; commit: string }
  | ({ status: "published" } & Published);

type Change = { branch: string; commit: string; endedAt: string };
type PullRequest = { state: "open" | "closed"; closed_at: string | null; head: { sha: string } };

// What is not there is an answer of GitHub, which a wait tells from a read that did not work.
const ANSWERS: Partial<Record<number, RepositoryErrorCode>> = { 404: "not_found", 422: "invalid_input" };

// Why a read of GitHub gave nothing. A limit says so in its text, with the status of a refusal.
export async function notRead(response: Response, path: string) {
  const { status, headers } = response;
  const code = isUnavailable({ status, headers, message: await response.text() }) ? "unavailable" : (ANSWERS[status] ?? "internal");
  return new RepositoryError(code, `GitHub answered ${status} for ${path}`);
}

export function repositoryAccess(store: ThreadRepositoryStore, writeAccess: WriteAccess, { url, keep }: { url: string; keep: KeepPassing }) {
  async function loadThread(threadId: string, states: ThreadState[]) {
    const thread = await store.load(threadId);
    if (!thread) throw new RepositoryError("not_found", "Thread not found");
    if (!states.includes(thread.state)) {
      throw new RepositoryError("invalid_state", `Not possible while the thread is ${thread.state}`);
    }
    return thread;
  }

  function withAccess(thread: ThreadRepository) {
    const access = effectiveAccess(thread);
    if (!thread.repository || access === "none") {
      throw new RepositoryError("access_not_allowed", "This thread has no repository access");
    }
    return { repository: thread.repository, access };
  }

  function ask(token: string, repository: string, path: string, accept = "application/vnd.github+json") {
    return fetch(`https://api.github.com/repos/${repository}${path}`, {
      headers: {
        Accept: accept,
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
  }

  // Null for each one that is not a file of the default branch.
  async function filesOf(person: string, repository: string, paths: string[]): Promise<(Buffer | null)[]> {
    const { token } = await writeAccess.readToken(person, repository);
    return Promise.all(
      paths.map(async (path) => {
        const address = `/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
        const response = await ask(token, repository, address, "application/vnd.github.raw+json");
        if (response.status === 404) return null;
        if (!response.ok) throw await notRead(response, path);
        // A folder is a list in JSON.
        if (response.headers.get("content-type")?.startsWith("application/json")) return null;
        return Buffer.from(await response.arrayBuffer());
      }),
    );
  }

  const cloneGrant = (repository: string, access: RepositoryGrant["access"], ticket: string): RepositoryGrant => ({
    access,
    cloneUrl: new URL(`${gitHubProxy}/git/${repository}.git`, url).href,
    token: ticket,
  });

  return {
    filesOf,
    cloneGrant,
    available: writeAccess.available,
    check: writeAccess.check,
    signInClient: writeAccess.signInClient,
    exchangeCode: writeAccess.exchangeCode,
    keepTokens: writeAccess.keepTokens,
    change: writeAccess.change,

    async read(person: string, repository: string, path: string): Promise<unknown> {
      const { token } = await writeAccess.readToken(person, repository);
      const response = await ask(token, repository, path);
      if (!response.ok) throw await notRead(response, path);
      return response.json().catch((error) => {
        throw error instanceof SyntaxError ? new RepositoryError("internal", `GitHub answered ${response.status} without JSON for ${path}`) : error;
      });
    },

    async pullRequest(person: string, repository: string, number: number): Promise<unknown> {
      const { token } = await writeAccess.reviewToken(person, repository);
      const response = await ask(token, repository, `/pulls/${number}`);
      if (!response.ok) throw await notRead(response, `/pulls/${number}`);
      return response.json();
    },

    // As a machine reads it, for the server itself.
    readAs: (request: Request, reader: Reader) => askGitHub(request, () => Promise.resolve(reader), writeAccess.proxyToken),

    // When each change got to the default branch, or its pull request was merged or closed. "before" is a change that
    // is there and has no time of its own, and null one that is not there yet.
    async landings(person: string, repository: string, changes: Change[]): Promise<(string | "before" | null)[]> {
      const { token } = await writeAccess.reviewToken(person, repository);
      const read = async <T>(path: string) => {
        const response = await ask(token, repository, path);
        // A commit that was only on a deleted branch.
        if (response.status === 404) return null;
        if (!response.ok) throw await notRead(response, path);
        return (await response.json()) as T;
      };
      const main = (await read<{ default_branch: string }>(""))?.default_branch;
      return Promise.all(
        changes.map(async ({ branch, commit, endedAt }) => {
          if (branch === main) return "before";
          const head = encodeURIComponent(`${repository.split("/")[0]}:${branch}`);
          const pulls = (await read<PullRequest[]>(`/pulls?state=all&per_page=100&head=${head}`)) ?? [];
          if (pulls.some(({ state }) => state === "open")) return null;
          // One that was closed before this turn pushed more commits is about earlier work.
          const closed = pulls.flatMap(({ closed_at, head }) =>
            closed_at && (head.sha === commit || Date.parse(closed_at) > Date.parse(endedAt)) ? [closed_at] : [],
          );
          if (closed.length) return closed.toSorted().at(-1)!;
          const compared = await read<{ ahead_by: number }>(`/compare/${encodeURIComponent(String(main))}...${commit}`);
          return compared?.ahead_by === 0 ? "before" : null;
        }),
      );
    },

    // Of the default branch. Null for what is not there or is a folder.
    async readFiles(threadId: string, paths: string[]): Promise<{ repository: string; files: (Buffer | null)[] }> {
      const { ownerId, repository } = await loadThread(threadId, ["queued"]);
      if (!repository) return { repository: "", files: paths.map(() => null) };
      if (!paths.length) return { repository, files: [] };
      return { repository, files: await filesOf(ownerId, repository, paths) };
    },

    // The machine reads the repository through the proxy, with the ticket of its worker.
    async grant(threadId: string, ticket: string): Promise<RepositoryGrant> {
      const { repository, access } = withAccess(await loadThread(threadId, ["queued", "running"]));
      return cloneGrant(repository, access, ticket);
    },

    proxy(request: Request, ticket: { threadId: string; stateVersion: number } | null, ofServer: (() => Promise<Reader>) | null) {
      const load = async () => {
        const thread = ticket && (await loadThread(ticket.threadId, ["running"]));
        if (thread?.stateVersion !== ticket?.stateVersion || !thread) {
          throw new RepositoryError("access_not_allowed", "A machine reads GitHub only while its thread works");
        }
        return { reader: `thread ${thread.threadId}`, person: thread.ownerId, repository: withAccess(thread).repository };
      };
      return proxyGitHub(request, ofServer ?? load, writeAccess.proxyToken, keep);
    },

    // A conflict with the default branch pushes the commits to the branch of the thread only if it ends the delivery.
    async deliver(threadId: string, commit: string, conflictEnds: boolean): Promise<DeliveryResult> {
      if (!/^[0-9a-f]{40}$/.test(commit)) {
        throw new RepositoryError("invalid_input", "A full commit id is required");
      }
      const thread = await loadThread(threadId, ["running", "done"]);
      const earlier = await store.published(thread, commit);
      if (earlier) return { status: "published", ...earlier };
      if (!thread.repository || effectiveAccess(thread) !== "write") {
        throw new RepositoryError("access_not_allowed", "This thread has no write access");
      }
      if (!thread.delivery) return { status: "kept", commit };

      const ownBranch = `anvil/${threadId}`;
      const { branch = ownBranch, pullRequest } = thread.delivery;
      const published = await writeAccess.publish({
        person: thread.ownerId,
        threadId,
        repository: thread.repository,
        commit,
        branch,
        pullRequest: pullRequest
          ? {
              title: pullRequest.title ?? thread.title,
              body: await signed(pullRequest.body ?? "", thread.ownerId, threadUrl(threadId)),
              base: pullRequest.base,
              draft: pullRequest.draft ?? false,
            }
          : null,
        toDefault: thread.deliverToDefault ? { fallbackBranch: conflictEnds ? ownBranch : null } : null,
      });
      // After a conflict that the agent solves nothing was pushed.
      if (!published.code || conflictEnds) await store.keepPublished(thread, commit, published);
      return { status: "published", ...published };
    },
  };
}

export type RepositoryAccess = ReturnType<typeof repositoryAccess>;
