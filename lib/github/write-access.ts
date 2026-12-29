import type { BundleStore, InvokeAction, WriteLog } from "@/lib/contracts/pr11";
import type { ThreadAccess } from "@/lib/threads/types";
import type { ActionRequest, ActionResponse, Published, WorkspaceToken } from "./action/protocol";
import { RepositoryError } from "./errors";

export interface PublishInput {
  threadId: string;
  repository: string;
  commit: string;
  branch: string;
  pullRequest: { title: string; body: string; base?: string; draft: boolean } | null;
}

export interface WriteAccess {
  workspaceToken(repository: string, access: Exclude<ThreadAccess, "none">): Promise<WorkspaceToken>;
  publish(input: PublishInput): Promise<Published>;
}

export function trustedActionWriteAccess(invoke: InvokeAction, bundles: BundleStore): WriteAccess {
  async function call<T>(request: ActionRequest) {
    const response = (await invoke(request)) as ActionResponse<T>;
    if (!response.ok) throw new RepositoryError(response.code, response.message);
    return response.result;
  }

  return {
    workspaceToken: (repository) => call({ action: "read-token", repository }),
    async publish({ threadId, ...input }) {
      const bundleUrl = await bundles.downloadUrl(threadId, input.commit);
      return call({ action: "publish", ...input, bundleUrl });
    },
  };
}

export function grantedWriteAccess(access: WriteAccess, log: WriteLog): WriteAccess {
  return {
    workspaceToken: access.workspaceToken,
    async publish(input) {
      const writeId = await log.start(input.threadId, input.branch);
      const published = await access.publish(input);
      await log
        .finish(writeId, published.pullRequestUrl)
        .catch((error) =>
          console.error("The push was not recorded as finished", error instanceof Error ? error.message : "unknown"),
        );
      return published;
    },
  };
}
