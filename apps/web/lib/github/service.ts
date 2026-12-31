import type { ThreadState } from "@/lib/threads/types";
import type { Published, RepositoryGrant } from "@anvil/protocol";
import { RepositoryError } from "@anvil/protocol";
import { threadUrl } from "@/lib/mcp/links";
import { effectiveAccess, type ThreadRepository } from "./policy";
import { signed } from "./signature";
import type { WriteAccess } from "./write-access";

export type ThreadRepositoryStore = { load(threadId: string): Promise<ThreadRepository | null> };

export type DeliveryResult =
  | { status: "kept"; commit: string }
  | ({ status: "published" } & Published);

type Change = { branch: string; commit: string; endedAt: string };
type PullRequest = { state: "open" | "closed"; closed_at: string | null; head: { sha: string } };

export function repositoryAccess(store: ThreadRepositoryStore, writeAccess: WriteAccess) {
  async function loadThread(threadId: string, states: ThreadState[]) {
    const thread = await store.load(threadId);
    if (!thread) throw new RepositoryError("not_found", "Thread not found");
    if (!states.includes(thread.state)) {
      throw new RepositoryError("invalid_state", `Not possible while the thread is ${thread.state}`);
    }
    return thread;
  }

  const get = async (person: string, repository: string, path: string, accept: string) =>
    ask((await writeAccess.workspaceToken(person, repository, "read")).token, repository, path, accept);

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

  return {
    available: writeAccess.available,
    check: writeAccess.check,
    signInClient: writeAccess.signInClient,
    exchangeCode: writeAccess.exchangeCode,
    keepTokens: writeAccess.keepTokens,
    change: writeAccess.change,

    async read(person: string, repository: string, path: string): Promise<unknown> {
      const response = await get(person, repository, path, "application/vnd.github+json");
      if (!response.ok) throw new RepositoryError("internal", `GitHub answered ${response.status} for ${path}`);
      return response.json();
    },

    // When each change got to the default branch, or its pull request was merged or closed. "before" is a change that
    // is there and has no time of its own, and null one that is not there yet.
    async landings(person: string, repository: string, changes: Change[]): Promise<(string | "before" | null)[]> {
      const { token } = await writeAccess.reviewToken(person, repository);
      const read = async <T>(path: string) => {
        const response = await ask(token, repository, path);
        // A commit that was only on a deleted branch.
        if (response.status === 404) return null;
        if (!response.ok) throw new RepositoryError("internal", `GitHub answered ${response.status} for ${path}`);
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

    async readFile(threadId: string, path: string): Promise<string | null> {
      const { ownerId, repository } = await loadThread(threadId, ["queued"]);
      if (!repository) return null;
      const response = await get(ownerId, repository, `/contents/${path}`, "application/vnd.github.raw+json");
      if (response.status === 404) return null;
      if (!response.ok) throw new RepositoryError("internal", `GitHub answered ${response.status} for ${path}`);
      return response.text();
    },

    async grant(threadId: string): Promise<RepositoryGrant> {
      const thread = await loadThread(threadId, ["queued", "running"]);
      const access = effectiveAccess(thread);
      if (!thread.repository || access === "none") {
        throw new RepositoryError("access_not_allowed", "This thread has no repository access");
      }
      return { ...(await writeAccess.workspaceToken(thread.ownerId, thread.repository, access)), access };
    },

    // A conflict with the default branch pushes the commits to the branch of the thread only if it ends the delivery.
    async deliver(threadId: string, commit: string, conflictEnds: boolean): Promise<DeliveryResult> {
      if (!/^[0-9a-f]{40}$/.test(commit)) {
        throw new RepositoryError("invalid_input", "A full commit id is required");
      }
      const thread = await loadThread(threadId, ["running", "done"]);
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
      return { status: "published", ...published };
    },
  };
}

export type RepositoryAccess = ReturnType<typeof repositoryAccess>;
