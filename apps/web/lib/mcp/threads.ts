import "server-only";
import { ModelChoiceError, type WantedModel } from "@anvil/protocol";
import type { ArtifactPage } from "@/lib/artifacts";
import { chooseClaudeAccount } from "@/lib/claude/accounts";
import { decidePlan, type Decision } from "@/lib/delegation/decide";
import { hasWriteGrant, projectAccess } from "@/lib/github/write-grants";
import type { PlanContent } from "@/lib/plans";
import type { PlanComment } from "@/lib/plans/outline";
import { availableRepositories, ProjectError, registerProject } from "@/lib/projects";
import { contentOf } from "@/lib/plans/drawn";
import { readPlan, submitPlan, type SubmitResult } from "@/lib/plans/store";
import { connection } from "@/lib/router/server";
import { adminClient } from "@/lib/supabase/admin";
import { choiceOf } from "@/lib/threads/choice";
import { ThreadError } from "@/lib/threads/core";
import { threadCore } from "@/lib/threads/server";
import type { Actor, DeliveryRequest, Thread, ThreadAccess } from "@/lib/threads/types";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { accountId, accountWork } from "./claude-accounts";
import { ToolError, type ToolErrorCode } from "./errors";
import { reviewUrl, WRITE_ACCESS_URL } from "./links";
import { needsEveryProject, reaches } from "./scope";

type NewThread = {
  prompt: string;
  title?: string;
  project?: string;
  access?: ThreadAccess;
  planFirst?: boolean;
  wanted: WantedModel;
  claudeAccount?: string;
  delivery?: DeliveryRequest;
  idempotencyKey?: string;
};

// An agent between two steps reads a message within seconds. One inside a long step does not, so nobody waits for it.
const READ_WITHIN = 8_000;
const LOOK_AGAIN = 500;

const messages: Partial<Record<ToolErrorCode, string>> = {
  not_found: "There is no such thread.",
  invalid_input: "The thread core refused these values.",
  invalid_state: "The thread's current state does not allow this.",
  idempotency_conflict: "This idempotency_key was already used for a different thread.",
  approval_pending: "The thread is waiting for approval, not for a reply. Use approve or request_changes.",
  owned_by_recipe: "A recipe run is using this thread, so only the run continues it. Answer the run or cancel it.",
  stale_plan: "The proposal changed. Read the latest one with plan.",
  own_plan: "You submitted this proposal, so only the owner can decide it. Send them review_url.",
  not_delegated: "Only the owner can decide this. Send them review_url.",
};

function refusal(code: ToolErrorCode, thread: Thread) {
  return new ToolError(code, messages[code] ?? code, {
    currentState: thread.state,
    reviewUrl:
      (code === "not_delegated" || code === "own_plan") && thread.latest_plan_version
        ? reviewUrl(thread.id, thread.latest_plan_version)
        : undefined,
  });
}

export async function translated<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ModelChoiceError) throw new ToolError("invalid_input", error.message);
    if (!(error instanceof ThreadError)) throw error;
    const code = (error.code === "version_conflict" ? "stale_plan" : error.code) as ToolErrorCode;
    const message = messages[code];
    if (!message) throw error;
    throw new ToolError(code, message, { currentState: error.currentState ?? undefined });
  }
}

function present(thread: Thread) {
  const used = thread.models_used ?? [];
  return {
    id: thread.id,
    title: thread.title,
    state: thread.state,
    stateVersion: thread.state_version,
    waitingFor: thread.waiting_for,
    response: thread.response,
    outputs: thread.failure?.delivery ? { delivery: thread.failure.delivery } : thread.outputs,
    settled: thread.settled_at !== null,
    machine: thread.machine_report ?? null,
    failure: thread.failure?.message ?? null,
    choice: choiceOf(thread),
    used: used.filter(({ turn }) => turn === used.at(-1)?.turn),
    claude: thread.claude && { name: thread.claude.name, state: thread.claude.state, until: thread.claude.until },
    undelivered: (thread.undelivered ?? []).map(({ id, message, created_at }) => ({ id, message, sentAt: created_at })),
  };
}

export type BotThread = ReturnType<typeof present>;

const actor = (bot: BotIdentity): Actor => ({ kind: "bot", id: bot.id });

export async function findProject(bot: BotIdentity, name: string) {
  let visible = adminClient().from("projects").select("id, name, repository").eq("owner_id", bot.ownerId);
  if (bot.projectIds) visible = visible.in("id", bot.projectIds);
  const { data, error } = await visible
    .ilike(name.includes("/") ? "repository" : "name", name.replace(/[\\%_]/g, "\\$&"))
    .order("created_at")
    .limit(1)
    .maybeSingle<{ id: string; name: string; repository: string | null }>();
  if (error) throw new Error(`Loading the project failed: ${error.code}`);
  if (!data) throw new ToolError("project_not_found", `There is no project with the name or repository ${name}. list_projects shows them, and register_project adds one.`);
  return data;
}

async function projectWork<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ProjectError) throw new ToolError("repository_not_available", error.message);
    throw error;
  }
}

async function botName(bot: BotIdentity) {
  const { data, error } = await adminClient()
    .from("clients")
    .select("name")
    .eq("id", bot.id)
    .single<{ name: string }>();
  if (error) throw new Error(`Loading the bot failed: ${error.code}`);
  return data.name;
}

async function decide(
  bot: BotIdentity,
  thread: Thread,
  plan: { version: number; sha256: string },
  decision:
    | Pick<Extract<Decision, { decision: "approved" }>, "decision" | "note" | "wanted">
    | Pick<Extract<Decision, { decision: "changes_requested" }>, "decision" | "comments">,
) {
  const decided = decidePlan({
    actor: { kind: "bot", bot: { id: bot.id, name: await botName(bot) } },
    threadId: thread.id,
    planVersion: plan.version,
    planSha256: plan.sha256,
    ...decision,
  });
  const result = await translated(decided);
  if (!result.ok) {
    if (result.code === "unknown_section") {
      throw new ToolError("invalid_input", "A comment names a section_id this plan version does not have.", {
        currentState: thread.state,
      });
    }
    throw refusal(result.code, thread);
  }
  return {
    ...result,
    thread: {
      ...present(thread),
      state: result.state,
      stateVersion: result.stateVersion,
      waitingFor: null,
    },
  };
}

// A plan belongs to its project, so every bot that reaches the project can read and change it, whoever wrote it.
export async function loadPlanned(bot: BotIdentity, threadId: string) {
  const thread = await translated(threadCore().get(threadId, { kind: "owner", id: bot.ownerId }));
  if (!reaches(bot, thread.project_id) || (thread.client_id !== bot.id && !thread.latest_plan_version)) {
    throw new ToolError("not_found", messages.not_found!);
  }
  if (!thread.latest_plan_version) throw new ToolError("no_plan", "This thread has no proposal.", { currentState: thread.state });
  return thread;
}

export function submitted(result: SubmitResult, currentState?: Thread["state"]) {
  if (result.ok) return { thread: present(result.thread), version: result.version, sha256: result.sha256 };
  throw new ToolError("invalid_input", result.errors.map(({ path, message }) => (path ? `${path}: ${message}` : message)).join("\n"), { currentState });
}

export function botThreads() {
  const core = threadCore();
  async function load(bot: BotIdentity, threadId: string) {
    const thread = await translated(core.get(threadId, actor(bot)));
    if (!reaches(bot, thread.project_id)) throw new ToolError("not_found", messages.not_found!);
    return thread;
  }
  // A token that a bot issued cannot decide a plan, or a bot could approve its own through another one.
  async function loadToDecide(bot: BotIdentity, threadId: string) {
    const thread = await load(bot, threadId);
    if (bot.projectIds) throw refusal("not_delegated", thread);
    return thread;
  }

  return {
    async create(bot: BotIdentity, input: NewThread) {
      if (!input.project) needsEveryProject(bot, "start a thread without a project");
      const project = input.project ? await findProject(bot, input.project) : null;
      const access = input.access ?? (project?.repository ? "read" : "none");
      if (access !== "none" && !project?.repository) {
        throw new ToolError(
          "access_not_allowed",
          "Repository access needs a project that has a repository.",
        );
      }
      if (input.delivery && access !== "write") {
        throw new ToolError("access_not_allowed", "Delivery needs write access.");
      }
      if (access === "write" && !(project && (await hasWriteGrant(project.id, bot.id)))) {
        throw new ToolError(
          "write_not_granted",
          `This bot has no write access to ${input.project}. Only the owner can turn it on, at ${WRITE_ACCESS_URL}. Access read still works.`,
        );
      }
      const thread = await translated(
        core.create(
          {
            prompt: input.prompt,
            title: input.title,
            project_id: project?.id,
            repository: project?.repository ?? undefined,
            access,
            ask_first: input.planFirst,
            ...input.wanted,
            claude_account_id: await accountId(bot, input.claudeAccount),
            delivery: input.delivery,
            idempotency_key: input.idempotencyKey,
          },
          { kind: "bot", id: bot.id },
        ),
      );
      return present(thread);
    },

    async get(bot: BotIdentity, threadId: string) {
      return present(await load(bot, threadId));
    },

    async listOpen(bot: BotIdentity) {
      return (await translated(core.listOpen(actor(bot)))).filter(({ project_id }) => reaches(bot, project_id)).map(present);
    },

    projects: projectAccess,

    repositories(bot: BotIdentity) {
      needsEveryProject(bot, "list other repositories");
      return projectWork(availableRepositories(bot.ownerId));
    },

    register(bot: BotIdentity, repository: string) {
      needsEveryProject(bot, "register a project");
      return projectWork(registerProject(bot.ownerId, repository));
    },

    async plan(bot: BotIdentity, threadId: string, version?: number) {
      const thread = await loadPlanned(bot, threadId);
      const exists = !version || version <= thread.latest_plan_version!;
      const plan = exists ? await readPlan(adminClient(), thread.id, version) : null;
      if (!plan) {
        throw new ToolError("version_not_found", "There is no such plan version.", {
          currentState: thread.state,
        });
      }
      return { version: plan.version, sha256: plan.sha256, html: plan.html, summary: plan.summary, content: contentOf(plan.spec) };
    },

    async submitPlan(bot: BotIdentity, threadId: string, content: PlanContent, baseCommit?: string) {
      const stored = await load(bot, threadId);
      if (stored.waiting_for !== "approval") throw refusal("invalid_state", stored);
      return submitted(await translated(submitPlan(stored, content, { kind: "bot", id: bot.id }, baseCommit)), stored.state);
    },

    async approve(bot: BotIdentity, threadId: string, plan: { version: number; sha256: string }, note?: string, wanted?: WantedModel) {
      const stored = await loadToDecide(bot, threadId);
      const { thread, decidedBy, onBehalfOf, delegationId } = await decide(
        bot,
        stored,
        plan,
        { decision: "approved", note, wanted },
      );
      if (!onBehalfOf || !delegationId) throw new Error("A bot approval has no delegation");
      return { thread, approvedBy: decidedBy, onBehalfOf, delegationId };
    },

    async requestChanges(bot: BotIdentity, threadId: string, version: number, comments: PlanComment[]) {
      const stored = await loadToDecide(bot, threadId);
      if (!stored.latest_plan_sha256) throw refusal("invalid_state", stored);
      if (version !== stored.latest_plan_version) throw refusal("stale_plan", stored);
      const { thread } = await decide(
        bot,
        stored,
        { version, sha256: stored.latest_plan_sha256 },
        { decision: "changes_requested", comments },
      );
      return thread;
    },

    async reply(bot: BotIdentity, threadId: string, message: string, wanted: WantedModel, idempotencyKey?: string, claudeAccount?: string) {
      const account = await accountId(bot, claudeAccount);
      await load(bot, threadId);
      if (account) await accountWork(chooseClaudeAccount(bot.ownerId, { thread: threadId }, account));
      const sent = await translated(
        core.send(threadId, { message, ...wanted, idempotency_key: idempotencyKey }, { kind: "bot", id: bot.id }),
      );
      let thread = await load(bot, threadId);
      const until = Date.now() + READ_WITHIN;
      let delivered = sent.delivered_at !== null;
      while (!delivered && thread.state === "running" && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN));
        delivered = await core.isDelivered(sent.id);
        thread = await load(bot, threadId);
      }
      return { ...present(thread), message: { id: sent.id, delivered } };
    },

    async settle(bot: BotIdentity, threadId: string, settled: boolean) {
      await load(bot, threadId);
      return present(await translated(core.place(threadId, { settled }, { kind: "bot", id: bot.id })));
    },

    async artifacts(bot: BotIdentity, threadId: string, filter: { type?: string; cursor?: string }): Promise<ArtifactPage> {
      await load(bot, threadId);
      return (await connection()?.artifacts.list(threadId, filter)) ?? { items: [], nextCursor: null };
    },

    async cancel(bot: BotIdentity, threadId: string, reason?: string) {
      await load(bot, threadId);
      return present(
        await translated(core.transition(threadId, { action: "cancel", reason }, actor(bot))),
      );
    },
  };
}

export type BotThreads = ReturnType<typeof botThreads>;
