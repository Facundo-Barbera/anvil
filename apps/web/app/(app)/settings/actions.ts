"use server";

import { call, rows } from "@anvil/server/database/client";
import { sql } from "@anvil/server/database/sql";
import { agentNames, agents, chooseModel, defaultChoice, ModelChoiceError, type Agent, type ModelChoice } from "@anvil/protocol";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  AccountError,
  addAccount,
  chooseForProject as chooseAccount,
  removeAccount,
  renameAccount,
  replaceToken,
} from "@anvil/server/accounts/accounts";
import { createDelegation, revokeDelegation, type CreateDelegationError } from "@/lib/delegation/delegations";
import { PersonError, setNoticeEmail } from "@/lib/people";
import { passkeyTime } from "@/lib/delegation/passkey-time";
import { directory } from "@/lib/delegation/sources";
import { grantWrite, revokeWrite, type GrantWriteError } from "@/lib/github/own-write-grants";
import { ProjectError } from "@anvil/server/projects";
import { changeRepositoryRule } from "@/lib/repository-rules";
import { addSecret, removeSecret, replaceSecret, SecretError } from "@anvil/server/secrets";
import { connection } from "@anvil/server/router/server";
import { ServerError, type DevServers } from "@anvil/server/servers";
import { requireAccess, type Owner } from "@/lib/session";
import { refusalOf } from "@anvil/server/passing";
import { chooseForProject } from "@anvil/server/threads/stored-choice";
import { wantedModel } from "@anvil/server/threads/wanted-model";
import { setSettleAfterDays } from "@anvil/server/threads/settling";
import { botHandle } from "@anvil/server/tokens/bot-name";
import { createToken } from "@anvil/server/tokens/token";
import { removeEndpoint } from "@anvil/server/webhooks/endpoints";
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
    const known = [AccountError, SecretError, ModelChoiceError, ProjectError, PersonError, ServerError].some((kind) => error instanceof kind);
    if (known) return { error: (error as Error).message };
    console.error(`${name} failed`, error instanceof Error ? error.message : "unknown");
    return { error: NOT_SAVED };
  }
}

const added = (kind: string, work: Promise<unknown>): Promise<ActionResult> =>
  work.then(
    () => ({}),
    (error) => {
      const { code } = refusalOf(error);
      if (code === "23505") return { error: `A ${kind} with that name already exists.` };
      if (code === "23514") return { error: "That name or repository is not valid." };
      throw error;
    },
  );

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

const agentGiven = z.enum(agents);

export async function addAccountOf(agent: Agent, form: FormData) {
  return change(`Adding an account of ${agentNames[agent]}`, async ({ id }) => {
    await addAccount(id, agentGiven.parse(agent), written(form, "name"), written(form, "token"));
    return {};
  });
}

export async function renameAccountOf(accountId: string, form: FormData) {
  return change("Renaming an account", async ({ id }) => {
    await renameAccount(id, accountId, written(form, "name"));
    return {};
  });
}

export async function replaceTokenOf(accountId: string, form: FormData) {
  return change("Replacing the token of an account", async ({ id, isTest }) => {
    await replaceToken(id, accountId, written(form, "token"), !isTest);
    return {};
  });
}

export async function removeAccountOf(accountId: string) {
  return change("Removing an account", async ({ id }) => {
    await removeAccount(id, accountId);
    return {};
  });
}

export async function chooseAccountOf(projectId: string, agent: Agent, accountId: string | null) {
  return change("Choosing the account of a project", async ({ id }) => {
    await chooseAccount(id, projectId, agentGiven.parse(agent), accountId);
    return {};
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
  return change("Adding a bot", ({ id }) =>
    added("bot", rows("Adding the bot", sql`insert into clients (owner_id, name) values (${id}, ${botHandle(written(form, "name"))})`)),
  );
}

export async function issueToken(clientId: string) {
  return change("Issuing a token", async ({ id }) => {
    const { token, hash, hint } = createToken();
    const passkeyAt = (await passkeyTime())?.toISOString() ?? null;
    try {
      await call("issue_client_token", { p_owner: id, p_client: clientId, p_hash: hash, p_hint: hint, p_passkey_at: passkeyAt }, "Issuing the token");
    } catch (error) {
      if (refusalOf(error).rule === "passkey_required") return { error: OLD_PASSKEY };
      throw error;
    }
    return { token };
  });
}

export async function revokeToken(clientId: string) {
  return change("Revoking a token", async ({ id }) => {
    await call("revoke_client_token", { p_owner: id, p_client: clientId, p_passkey_at: (await passkeyTime())?.toISOString() ?? null }, "Revoking the token");
    return {};
  });
}

export async function revokeNamedToken(tokenId: string) {
  return change("Revoking a token", async ({ id }) => {
    await call("revoke_named_token", { p_owner: id, p_token: tokenId }, "Revoking the token");
    return {};
  });
}

export async function removeWebhook(clientId: string, endpointId: string) {
  return change("Removing a webhook", async () => {
    const bots = await directory.bots();
    if (!bots.some(({ id }) => id === clientId)) return { error: "That bot no longer exists." };
    await removeEndpoint(clientId, endpointId);
    return {};
  });
}

export async function grantWriteAccess(projectId: string, clientId: string, form: FormData) {
  return change("Granting write access", async ({ id }) => {
    const failure = await grantWrite(id, { projectId, clientId, expiresAt: lastDay(form) });
    return failure ? { error: writeErrors[failure] } : {};
  });
}

export async function revokeWriteAccess(grantId: string) {
  return change("Revoking write access", async ({ id }) => {
    await revokeWrite(id, grantId);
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
    return (await chooseForProject(id, project, choice)) ? {} : { error: "There is no such project." };
  });
}
