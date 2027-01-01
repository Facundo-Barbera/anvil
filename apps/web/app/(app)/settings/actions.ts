"use server";

import { AGENT_MODEL, agents, chooseModel, defaultChoice, ModelChoiceError, wantedAgent, type Agent, type ModelChoice } from "@anvil/protocol";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  addClaudeAccount,
  chooseClaudeAccount,
  ClaudeAccountError,
  removeClaudeAccount,
  renameClaudeAccount,
  replaceClaudeToken,
} from "@/lib/claude/accounts";
import { createDelegation, revokeDelegation, type CreateDelegationError } from "@/lib/delegation/delegations";
import { PersonError, setNoticeEmail } from "@/lib/people";
import { passkeyTime } from "@/lib/delegation/passkey-time";
import { directory } from "@/lib/delegation/sources";
import { grantWrite, revokeWrite, type GrantWriteError } from "@/lib/github/write-grants";
import { ProjectError } from "@/lib/projects";
import { changeRepositoryRule } from "@/lib/repository-rules";
import { addSecret, removeSecret, replaceSecret, SecretError } from "@/lib/secrets";
import { connection } from "@/lib/router/server";
import { ServerError, type DevServers } from "@/lib/servers";
import { requireAccess, type Owner } from "@/lib/session";
import { adminClient } from "@/lib/supabase/admin";
import { serverClient } from "@/lib/supabase/server";
import { chooseAgentForProject, chooseForProject } from "@/lib/threads/choice";
import { wantedModel } from "@/lib/threads/requests";
import { setSettleAfterDays } from "@/lib/threads/settling";
import { botHandle } from "@/lib/tokens/bot-name";
import { createToken } from "@/lib/tokens/token";
import { removeEndpoint } from "@/lib/webhooks/endpoints";
import type { ActionResult } from "../action-dialog";

const NOT_SAVED = "anvil could not save that. Try again.";
const OLD_PASSKEY = "Your passkey check is older than 5 minutes. Try again.";
const PAST_DATE = "The last day must be in the future.";

const delegationErrors: Record<CreateDelegationError, string> = {
  passkey_not_fresh: OLD_PASSKEY,
  already_delegated: "This bot can already approve for that project. Revoke it first to change the last day.",
  invalid_input: PAST_DATE,
  not_found: "That bot or project no longer exists.",
};

const writeErrors: Record<GrantWriteError, string> = {
  passkey_required: OLD_PASSKEY,
  already_granted: "This bot already has write access to that project. Turn it off first to change the last day.",
  invalid_input: PAST_DATE,
  no_repository: "That project has no repository.",
  not_found: "That bot or project no longer exists.",
};

async function change(name: string, work: (owner: Owner) => Promise<ActionResult>): Promise<ActionResult> {
  const owner = await requireAccess("passkey");
  try {
    const result = await work(owner);
    if (!result.error) revalidatePath("/settings", "layout");
    return result;
  } catch (error) {
    const known = [ClaudeAccountError, SecretError, ModelChoiceError, ProjectError, PersonError, ServerError].some((kind) => error instanceof kind);
    if (known) return { error: (error as Error).message };
    console.error(`${name} failed`, error instanceof Error ? error.message : "unknown");
    return { error: NOT_SAVED };
  }
}

function insertResult(kind: string, error: { code: string } | null): ActionResult {
  if (!error) return {};
  if (error.code === "23505") return { error: `A ${kind} with that name already exists.` };
  if (error.code === "23514") return { error: "That name or repository is not valid." };
  throw new Error(error.code);
}

function lastDay(form: FormData) {
  const until = form.get("until");
  return until ? new Date(String(until)) : null;
}

export async function settleAfter(days: number | null) {
  return change("Changing when threads settle", async ({ id }) => {
    await setSettleAfterDays(id, days);
    return {};
  });
}

export async function saveNoticeEmail(form: FormData) {
  return change("Changing the address of the notices", async ({ id }) => {
    await setNoticeEmail(id, written(form, "email"));
    return {};
  });
}

const written = (form: FormData, field: string) => String(form.get(field) ?? "").trim();

export async function addAccount(agent: Agent, form: FormData) {
  return change("Adding an account", async ({ id }) => {
    await addClaudeAccount(id, written(form, "name"), written(form, "token"), z.enum(agents).parse(agent));
    return {};
  });
}

export async function renameAccount(accountId: string, form: FormData) {
  return change("Renaming an account", async ({ id }) => {
    await renameClaudeAccount(id, accountId, written(form, "name"));
    return {};
  });
}

export async function replaceAccount(accountId: string, form: FormData) {
  return change("Replacing the secret of an account", async ({ id, isTest }) => {
    await replaceClaudeToken(id, accountId, written(form, "token"), !isTest);
    return {};
  });
}

export async function removeAccount(accountId: string) {
  return change("Removing an account", async ({ id }) => {
    await removeClaudeAccount(id, accountId);
    return {};
  });
}

export async function chooseAccount(agent: Agent, projectId: string, accountId: string | null) {
  return change("Choosing the account of a project", async ({ id }) => {
    await chooseClaudeAccount(id, { project: projectId }, accountId, z.enum(agents).parse(agent));
    return {};
  });
}

// Without a model it is the one that the agent takes by itself.
export async function chooseAgentOf(project: string, agent: Agent, model: string | null) {
  return change("Choosing the agent of a project", async ({ id }) => {
    const wanted = z.object({ agent: z.enum(agents), agent_model: z.string().regex(AGENT_MODEL).optional() }).parse({ agent, agent_model: model ?? undefined });
    wantedAgent(wanted);
    return (await chooseAgentForProject(adminClient(), id, project, wanted)) ? {} : { error: "There is no such project." };
  });
}

// A place that the page already knows is not asked for in the form.
export async function addSecretTo(place: { name: string; project_id: string } | undefined, form: FormData) {
  return change("Adding a secret", async ({ id }) => {
    await addSecret(id, place ?? { name: written(form, "name"), project_id: written(form, "project") || null }, written(form, "value"));
    return {};
  });
}

export async function replaceSecretOf(secretId: string, form: FormData) {
  return change("Replacing a secret", async ({ id }) => {
    await replaceSecret(id, secretId, written(form, "value"));
    return {};
  });
}

export async function removeSecretOf(secretId: string) {
  return change("Removing a secret", async ({ id }) => {
    await removeSecret(id, secretId);
    return {};
  });
}

const withServers = (name: string, work: (servers: DevServers, id: string) => Promise<void>) =>
  change(name, async ({ id }) => {
    const connected = connection();
    if (!connected) return { error: "AWS is not connected yet." };
    await work(connected.servers, id);
    return {};
  });

export async function switchServers(on: boolean) {
  return withServers("Switching dev servers", (servers, id) => servers.switch(id, on));
}

export async function startServer(projectId: string, form: FormData) {
  return withServers("Starting a dev server", (servers, id) => servers.start(id, projectId, written(form, "branch")));
}

export async function stopServer(projectId: string) {
  return withServers("Stopping a dev server", (servers, id) => servers.stop(id, projectId));
}

export async function addBot(form: FormData) {
  return change("Adding a bot", async () => {
    const { error } = await (await serverClient())
      .from("clients")
      .insert({ name: botHandle(written(form, "name")) });
    return insertResult("bot", error);
  });
}

export async function issueToken(clientId: string) {
  return change("Issuing a token", async () => {
    const { token, hash, hint } = createToken();
    const { error } = await (await serverClient()).rpc("issue_client_token", {
      target_client: clientId,
      new_hash: hash,
      new_hint: hint,
    });
    if (error?.message === "passkey_required") return { error: OLD_PASSKEY };
    if (error) throw new Error(error.code);
    return { token };
  });
}

export async function revokeToken(clientId: string) {
  return change("Revoking a token", async () => {
    const { error } = await (await serverClient()).rpc("revoke_client_token", { target_client: clientId });
    if (error) throw new Error(error.code);
    return {};
  });
}

export async function revokeNamedToken(tokenId: string) {
  return change("Revoking a token", async () => {
    const { error } = await (await serverClient()).rpc("revoke_named_token", { target_token: tokenId });
    if (error) throw new Error(error.code);
    return {};
  });
}

export async function removeWebhook(clientId: string) {
  return change("Removing a webhook", async () => {
    const bots = await directory.bots();
    if (!bots.some(({ id }) => id === clientId)) return { error: "That bot no longer exists." };
    await removeEndpoint(clientId);
    return {};
  });
}

export async function grantWriteAccess(projectId: string, clientId: string, form: FormData) {
  return change("Granting write access", async () => {
    const failure = await grantWrite({ projectId, clientId, expiresAt: lastDay(form) });
    return failure ? { error: writeErrors[failure] } : {};
  });
}

export async function revokeWriteAccess(grantId: string) {
  return change("Revoking write access", async () => {
    await revokeWrite(grantId);
    return {};
  });
}

export async function deliverToDefault(projectId: string, allowed: boolean) {
  return change("Changing pushes to the default branch", async ({ id }) => {
    const failure = await changeRepositoryRule(id, projectId, allowed, await passkeyTime());
    return failure ? { error: writeErrors[failure] } : {};
  });
}

export async function delegate(form: FormData) {
  return change("Delegating", async ({ email: owner }) => {
    const [bots, projects, passkeyAt] = await Promise.all([
      directory.bots(),
      directory.projects(),
      passkeyTime(),
    ]);
    const bot = bots.find(({ id }) => id === form.get("bot"));
    const project = projects.find(({ id }) => id === form.get("project"));
    if (!bot || !project) return { error: "Choose a bot and a project." };
    const failure = await createDelegation({ owner, project, bot, expiresAt: lastDay(form), passkeyAt });
    return failure ? { error: delegationErrors[failure] } : {};
  });
}

export async function revokeApproval(delegationId: string) {
  return change("Revoking a delegation", async ({ email: owner }) => {
    await revokeDelegation(owner, delegationId);
    return {};
  });
}

export async function chooseModelOf(project: string, wanted: ModelChoice) {
  return change("Choosing the model of a project", async ({ id }) => {
    const choice = chooseModel(defaultChoice, z.object(wantedModel).parse(wanted));
    return (await chooseForProject(adminClient(), id, project, choice)) ? {} : { error: "There is no such project." };
  });
}
