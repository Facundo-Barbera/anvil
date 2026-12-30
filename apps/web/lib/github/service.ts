import type { ThreadState } from "@/lib/threads/types";
import type { Published, RepositoryGrant } from "@anvil/protocol";
import { RepositoryError } from "@anvil/protocol";
import { effectiveAccess, type ThreadRepository } from "./policy";
import type { WriteAccess } from "./write-access";

export type ThreadRepositoryStore = { load(threadId: string): Promise<ThreadRepository | null> };

export type DeliveryResult =
  | { status: "kept"; commit: string }
  | ({ status: "published" } & Published);

export function repositoryAccess(store: ThreadRepositoryStore, writeAccess: WriteAccess) {
  async function loadThread(threadId: string, states: ThreadState[]) {
    const thread = await store.load(threadId);
    if (!thread) throw new RepositoryError("not_found", "Thread not found");
    if (!states.includes(thread.state)) {
      throw new RepositoryError("invalid_state", `Not possible while the thread is ${thread.state}`);
    }
    return thread;
  }

  async function get(repository: string, path: string, accept: string) {
    const { token } = await writeAccess.workspaceToken(repository, "read");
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
    change: writeAccess.change,

    async read(repository: string, path: string): Promise<unknown> {
      const response = await get(repository, path, "application/vnd.github+json");
      if (!response.ok) throw new RepositoryError("internal", `GitHub answered ${response.status} for ${path}`);
      return response.json();
    },

    async readFile(threadId: string, path: string): Promise<string | null> {
      const { repository } = await loadThread(threadId, ["queued"]);
      if (!repository) return null;
      const response = await get(repository, `/contents/${path}`, "application/vnd.github.raw+json");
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
      return { ...(await writeAccess.workspaceToken(thread.repository, access)), access };
    },

    async deliver(threadId: string, commit: string): Promise<DeliveryResult> {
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
        threadId,
        repository: thread.repository,
        commit,
        branch,
        pullRequest: pullRequest
          ? {
              title: pullRequest.title ?? thread.title,
              body: pullRequest.body ?? "",
              base: pullRequest.base,
              draft: pullRequest.draft ?? false,
            }
          : null,
        toDefault: thread.deliverToDefault ? { fallbackBranch: ownBranch } : null,
      });
      return { status: "published", ...published };
    },
  };
}

export type RepositoryAccess = ReturnType<typeof repositoryAccess>;
