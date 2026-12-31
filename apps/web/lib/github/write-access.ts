import type { ThreadAccess } from "@/lib/threads/types";
import type { ActionRequest, ActionResponse, AvailableRepository, Published, PublishRequest, RepositoryChange, RepositoryChanged, WorkspaceToken } from "@anvil/protocol";
import { RepositoryError } from "@anvil/protocol";

export type BundleStore = { downloadUrl(threadId: string, commit: string): Promise<string> };

export type InvokeAction = (request: ActionRequest) => Promise<unknown>;

export type WriteLog = {
  start(threadId: string, branch: string): Promise<number>;
  finish(writeId: number, published: Published): Promise<void>;
};

type PublishInput = Omit<PublishRequest, "action" | "bundleUrl"> & { threadId: string };

export interface WriteAccess {
  available(): Promise<AvailableRepository[]>;
  workspaceToken(repository: string, access: Exclude<ThreadAccess, "none">): Promise<WorkspaceToken>;
  // Also reads pull requests. No machine gets it.
  reviewToken(repository: string): Promise<WorkspaceToken>;
  publish(input: PublishInput): Promise<Published>;
  change(repository: string, toDefault: boolean, change: RepositoryChange): Promise<RepositoryChanged>;
}

export function trustedActionWriteAccess(invoke: InvokeAction, bundles: BundleStore): WriteAccess {
  async function call<T>(request: ActionRequest) {
    const response = (await invoke(request)) as ActionResponse<T>;
    if (!response.ok) throw new RepositoryError(response.code, response.message);
    return response.result;
  }

  return {
    available: () => call({ action: "list-repositories" }),
    workspaceToken: (repository) => call({ action: "read-token", repository }),
    reviewToken: (repository) => call({ action: "read-token", repository, pullRequests: true }),
    async publish({ threadId, ...input }) {
      const bundleUrl = await bundles.downloadUrl(threadId, input.commit);
      return call({ action: "publish", ...input, bundleUrl });
    },
    change: (repository, toDefault, change) => call({ action: "change", repository, toDefault, change }),
  };
}

export function grantedWriteAccess(access: WriteAccess, log: WriteLog): WriteAccess {
  return {
    available: access.available,
    workspaceToken: access.workspaceToken,
    reviewToken: access.reviewToken,
    change: access.change,
    async publish(input) {
      const writeId = await log.start(input.threadId, input.branch);
      const published = await access.publish(input);
      // Nothing was pushed. The agent solves the conflict and it is tried again.
      if (published.code === "rebase_conflict" && input.toDefault?.fallbackBranch === null) return published;
      await log
        .finish(writeId, published)
        .catch((error) =>
          console.error("The push was not recorded as finished", error instanceof Error ? error.message : "unknown"),
        );
      return published;
    },
  };
}
