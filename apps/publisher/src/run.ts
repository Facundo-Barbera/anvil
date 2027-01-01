import { outageOf, RepositoryError, type Caller } from "@anvil/protocol";
import type { GitHubApp } from "./app";
import type { ActionRequest, ActionResponse } from "@anvil/protocol";
import { changeRepository, createTag } from "./change";
import { gitFailure } from "./git";
import { proxyToken } from "./proxy-token";
import { publish } from "./publish";

const REPOSITORY = /^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/;

function personOf(caller: Caller) {
  if ("person" in caller) return caller.person;
  throw new RepositoryError("access_not_allowed", "Only a person has tokens");
}

const isRelease = (caller: Caller | undefined) => caller !== undefined && "system" in caller;

// For what nobody expected: a connection that broke, a wait that was too long, AWS, or git.
function unexpected(error: unknown): ActionResponse<never> {
  const ofGit = error instanceof Error && "stderr" in error ? gitFailure(error as { stderr?: string }) : null;
  if (ofGit?.passes || outageOf(error)) return { ok: false, code: "unavailable", message: "The GitHub action failed" };
  // Only what git said is shown. Another message can have a signed address in it, and is in the log.
  const reason = ofGit?.reason ?? (error instanceof Error ? error.name : "unknown");
  return { ok: false, code: "internal", message: `The GitHub action failed, and trying again does not help: ${reason}` };
}

export async function runAction(
  loading: Promise<GitHubApp>,
  request: ActionRequest,
): Promise<ActionResponse<unknown>> {
  try {
    const app = await loading;
    if (request.action === "sign-in-client") return { ok: true, result: await app.signInClient() };
    if (request.action === "exchange-code") return { ok: true, result: await app.exchange(request) };
    if (isRelease(request.caller) && request.action !== "create-tag") {
      throw new RepositoryError("access_not_allowed", "A release may only create tags");
    }
    if (request.action === "list-repositories") return { ok: true, result: await app.repositories(request.caller) };
    if (request.action === "keep-tokens") return { ok: true, result: (await app.tokens.keep(personOf(request.caller), request.sealed)) ?? null };
    if (request.action === "renew-tokens") return { ok: true, result: (await app.tokens.renew(personOf(request.caller))) ?? null };
    if (!REPOSITORY.test(request.repository)) {
      throw new RepositoryError("invalid_input", "The repository must be written as owner/name");
    }
    if (request.action === "check-access") return { ok: true, result: await app.checkAccess(request.caller, request.repository) };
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
    return unexpected(error);
  }
}
