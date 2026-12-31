import { RepositoryError, type Caller } from "@anvil/protocol";
import type { GitHubApp } from "./app";
import type { ActionRequest, ActionResponse, AvailableRepository, ProxyToken, Published, RepositoryChanged, WorkspaceToken } from "@anvil/protocol";
import { changeRepository, createTag } from "./change";
import { proxyToken } from "./proxy-token";
import { publish } from "./publish";

const REPOSITORY = /^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;

const isRelease = (caller: Caller | undefined) => caller !== undefined && "system" in caller;

export async function runAction(
  loading: Promise<GitHubApp>,
  request: ActionRequest,
): Promise<ActionResponse<WorkspaceToken | ProxyToken | Published | RepositoryChanged | AvailableRepository[]>> {
  try {
    const app = await loading;
    if (isRelease(request.caller) && request.action !== "create-tag") {
      throw new RepositoryError("access_not_allowed", "A release may only create tags");
    }
    if (request.action === "list-repositories") return { ok: true, result: await app.repositories() };
    if (!REPOSITORY.test(request.repository)) {
      throw new RepositoryError("invalid_input", "The repository must be written as owner/name");
    }
    if (request.action === "read-token") {
      const token = await app.readToken(request.caller, request.repository, request.pullRequests);
      return { ok: true, result: { ...token, cloneUrl: app.cloneUrl(request.repository) } };
    }
    if (request.action === "proxy-token") return { ok: true, result: await proxyToken(app, request) };
    if (request.action === "create-tag") return { ok: true, result: await createTag(app, request) };
    if (request.action === "change") return { ok: true, result: await changeRepository(app, request) };
    return { ok: true, result: await publish(app, request) };
  } catch (error) {
    if (error instanceof RepositoryError) {
      return { ok: false, code: error.code, message: error.message };
    }
    console.error("GitHub action failed", request.action, error instanceof Error ? error.message : "unknown");
    return { ok: false, code: "internal", message: "The GitHub action failed" };
  }
}
