import type { ActionRequest, ActionResponse, AvailableRepository, GitHubUser, ProxyPermission, ProxyToken, Published, PublishRequest, RepositoryChange, RepositoryChanged, WorkspaceToken } from "@anvil/protocol";
import { RepositoryError } from "@anvil/protocol";

export type BundleStore = { downloadUrl(threadId: string, commit: string): Promise<string> };

export type InvokeAction = (request: ActionRequest) => Promise<unknown>;

export type WriteLog = {
  // The same commit again in the same turn is the same write.
  start(threadId: string, branch: string, commit: string): Promise<number>;
  finish(writeId: number, published: Published): Promise<void>;
};

type PublishInput = Omit<PublishRequest, "action" | "caller" | "bundleUrl"> & { person: string; threadId: string };

// person is the user whose work it is.
export interface WriteAccess {
  available(person: string): Promise<AvailableRepository[]>;
  // No machine gets one of these. The second also reads pull requests.
  readToken(person: string, repository: string): Promise<WorkspaceToken>;
  // Fails with access_lost when GitHub says no.
  check(person: string, repository: string): Promise<void>;
  signInClient(): Promise<{ clientId: string | null }>;
  // sealed holds the tokens of this user, which only the publisher can open.
  exchangeCode(input: { code: string; verifier: string; redirectUri: string }): Promise<GitHubUser & { sealed: string }>;
  keepTokens(person: string, sealed: string): Promise<void>;
  reviewToken(person: string, repository: string): Promise<WorkspaceToken>;
  // For one operation of the GitHub proxy.
  proxyToken(person: string, repository: string, permission: ProxyPermission): Promise<ProxyToken>;
  publish(input: PublishInput): Promise<Published>;
  change(person: string, repository: string, toDefault: boolean, change: RepositoryChange): Promise<RepositoryChanged>;
}

export function trustedActionWriteAccess(invoke: InvokeAction, bundles: BundleStore): WriteAccess {
  async function call<T>(request: ActionRequest) {
    const response = (await invoke(request)) as ActionResponse<T>;
    if (!response.ok) throw new RepositoryError(response.code, response.message);
    return response.result;
  }

  return {
    available: (person) => call({ action: "list-repositories", caller: { person } }),
    readToken: (person, repository) => call({ action: "read-token", caller: { person }, repository }),
    check: async (person, repository) => void (await call({ action: "check-access", caller: { person }, repository })),
    signInClient: () => call({ action: "sign-in-client" }),
    exchangeCode: (input) => call({ action: "exchange-code", ...input }),
    keepTokens: async (person, sealed) => void (await call({ action: "keep-tokens", caller: { person }, sealed })),
    reviewToken: (person, repository) => call({ action: "read-token", caller: { person }, repository, pullRequests: true }),
    proxyToken: (person, repository, permission) => call({ action: "proxy-token", caller: { person }, repository, permission }),
    async publish({ person, threadId, ...input }) {
      const bundleUrl = await bundles.downloadUrl(threadId, input.commit);
      return call({ action: "publish", caller: { person }, ...input, bundleUrl });
    },
    change: (person, repository, toDefault, change) => call({ action: "change", caller: { person }, repository, toDefault, change }),
  };
}

export function grantedWriteAccess(access: WriteAccess, log: WriteLog): WriteAccess {
  return {
    ...access,
    async publish(input) {
      const writeId = await log.start(input.threadId, input.branch, input.commit);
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
