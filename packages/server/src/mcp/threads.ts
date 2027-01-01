import "server-only";
import { ModelChoiceError, type WantedModel } from "@anvil/protocol";
import type { ArtifactPage } from "../artifacts";
import { chooseForThread } from "../accounts/accounts";
import { decidePlan, type Decision } from "../delegation/decide";
import { hasWriteGrant, projectAccess } from "../github/write-grants";
import type { PlanContent } from "../plans/index";
import type { PlanComment } from "../plans/outline";
import { HANDED_OVER, prepareFlow } from "../plans/run";
import { availableRepositories, ProjectError, registerProject } from "../projects";
import { contentOf } from "../plans/drawn";
import { listPlanVersions, readPlan, submitPlan, type SubmitResult } from "../plans/store";
import { listDecisions } from "../plans/threads";
import { RecipeError } from "../recipes/runs";
import { connection } from "../router/server";
import { adminClient } from "../supabase/admin";
import { choiceOf } from "../threads/choice";
import { setupOfThread, type ShownSetup } from "../setup";
import { threadSetup } from "../setups";
import { ThreadError } from "../threads/core";
import { whyNotAchieved } from "../threads/result";
import { threadCore } from "../threads/server";
import type { Actor, DeliveryRequest, ListedThread, Thread, ThreadAccess } from "../threads/types";
import type { BotIdentity } from "../tokens/authenticate";
import { accountWork, readAccount, type NamedAccount } from "./accounts";
import { ToolError, type ToolErrorCode } from "./errors";
import { WRITE_ACCESS_URL } from "./links";
import { needsEveryProject, reaches } from "./scope";

type NewThread = {
  prompt: string;
  title?: string;
  project?: string;
  access?: ThreadAccess;
  planFirst?: boolean;
  wanted: WantedModel;
  accounts: NamedAccount;
  follow: boolean;
  delivery?: DeliveryRequest;
  idempotencyKey?: string;
};

// An agent between two steps reads a message within seconds. One inside a long step does not, so nobody waits for it.
const READ_WITHIN = 8_000;
const LOOK_AGAIN = 500;

const OTHER_AGENT = "An account or a model belongs to one agent, and a thread keeps the one that it began with. Choose one of that agent, or start a new thread.";

const messages: Partial<Record<ToolErrorCode, string>> = {
  not_found: "There is no such thread.",
  invalid_input: "The thread core refused these values.",
  invalid_state: "The thread's current state does not allow this.",
  idempotency_conflict: "This idempotency_key was already used for a different thread.",
  owned_by_recipe: "A recipe run is using this thread, so only the run continues it. Answer the run or cancel it.",
  other_agent: OTHER_AGENT,
  stale_plan: "The proposal changed. Read the latest one with plan.",
};

function refusal(code: ToolErrorCode, thread: Thread) {
  return new ToolError(code, messages[code] ?? code, { currentState: thread.state });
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

function present(thread: ListedThread) {
  const used = thread.models_used ?? [];
  return {
    id: thread.id,
    title: thread.title,
    state: thread.state,
    stateVersion: thread.state_version,
    waitingFor: thread.waiting_for,
    response: thread.response,
    outputs: thread.failure?.delivery ? { delivery: thread.failure.delivery } : thread.outputs,
    achieved: thread.state === "done" ? whyNotAchieved(thread.outputs) === null : null,
    follow: thread.follow === true,
    settled: thread.settled_at !== null,
    machine: thread.machine_report ?? null,
    // Only looked up for one thread at a time.
    setup: null as ShownSetup | null,
    failure: thread.failure?.message ?? null,
    choice: choiceOf(thread),
    used: used.filter(({ turn }) => turn === used.at(-1)?.turn),
    account: thread.claude && { name: thread.claude.name, state: thread.claude.state, until: thread.claude.until },
    undelivered: (thread.undelivered ?? []).map(({ id, message, created_at }) => ({ id, message, sentAt: created_at })),
  };
}

export type BotThread = ReturnType<typeof present>;

const actor = (bot: BotIdentity): Actor => (bot.verifying ? { kind: "owner", id: bot.ownerId } : { kind: "bot", id: bot.id });

export async function findProject(bot: BotIdentity, name: string) {
  let visible = adminClient().from("projects").select("id, name, repository").eq("owner_id", bot.ownerId).is("access_lost_at", null);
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

async function botName(id: string) {
  const { data, error } = await adminClient()
    .from("clients")
    .select("name")
    .eq("id", id)
    .single<{ name: string }>();
  if (error) throw new Error(`Loading the bot failed: ${error.code}`);
  return data.name;
}

async function decide(
  bot: BotIdentity,
  thread: Thread,
  plan: { version: number; sha256: string },
  decision:
    | Pick<Extract<Decision, { decision: "approved" }>, "decision" | "note" | "wanted" | "handOver" | "follow">
    | Pick<Extract<Decision, { decision: "changes_requested" }>, "decision" | "comments">,
) {
  const name = await botName(bot.id);
  const decided = decidePlan({
    actor: { kind: "bot", bot: { id: bot.id, name } },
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
    decidedBy: name,
    thread: {
      ...present(thread),
      state: result.state,
      stateVersion: result.stateVersion,
      waitingFor: null,
    },
  };
}

// The flow of a plan, started by the bot like any other run of its own. So it needs what such a run needs.
async function flowOf(bot: BotIdentity, thread: Thread, version: number, { note, wanted, follow, idempotencyKey }: Omit<ApprovalOfBot, "asFlow">) {
  if (thread.recipe_run_id) throw new ToolError("owned_by_recipe", "This thread is a step of a recipe run, which needs its work. Approve it without as_flow.", { currentState: thread.state });
  const plan = await readPlan(adminClient(), thread.id, version);
  const writes = plan?.spec.steps.some(({ changes }) => changes !== null);
  if (writes && thread.project_id && !(await hasWriteGrant(thread.project_id, bot.id))) {
    throw new ToolError("write_not_granted", `The steps of this flow change files, and this bot has no write access to the project. Only the owner can turn it on, at ${WRITE_ACCESS_URL}. Nothing was done.`, { currentState: thread.state });
  }
  return flowWork(prepareFlow({ id: bot.ownerId }, { threadId: thread.id, version, note, wanted, clientId: bot.id, follow, idempotencyKey }));
}

async function flowWork<T>(work: Promise<T>, prefix = ""): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof ModelChoiceError) throw new ToolError("invalid_input", prefix + error.message);
    if (error instanceof RecipeError) throw new ToolError(error.code, prefix + error.message);
    if (!prefix) throw error;
    console.error("The flow of a plan failed", error instanceof Error ? error.message : "unknown");
    throw new ToolError("internal", `${prefix}Try again.`, { retryable: true });
  }
}

const NOT_STARTED = "The plan is approved, but its flow did not start. Call approve again with as_flow and the same values to start it. ";

type ApprovalOfBot = { note?: string; wanted?: WantedModel; asFlow?: boolean; follow: boolean; idempotencyKey?: string };

// A plan belongs to its project, so every bot that reaches the project can read and change it, whoever wrote it.
export async function loadPlanned(bot: BotIdentity, threadId: string) {
  const thread = await translated(threadCore().get(threadId, { kind: "owner", id: bot.ownerId }));
  if (!reaches(bot, thread.project_id) || (thread.bot_id !== bot.id && !thread.latest_plan_version)) {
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
      const { account, wanted } = await readAccount(bot, input.accounts, input.wanted);
      const thread = await translated(
        core.create(
          {
            prompt: input.prompt,
            title: input.title,
            project_id: project?.id,
            repository: project?.repository ?? undefined,
            access,
            ask_first: input.planFirst,
            ...wanted,
            claude_account_id: account,
            delivery: input.delivery,
            follow: input.follow,
            idempotency_key: input.idempotencyKey,
          },
          { kind: "bot", id: bot.id },
        ),
      );
      return present(thread);
    },

    async get(bot: BotIdentity, threadId: string) {
      const [thread, setup] = await Promise.all([load(bot, threadId), threadSetup(threadId).catch(() => null)]);
      const { state, state_version: version, failure, updated_at: updatedAt } = thread;
      return { ...present(thread), setup: setupOfThread({ setup, state, version, failure, updatedAt }) };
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
      // Only the bot that launched the thread decides, and that can be another one than the bot that reads.
      const [decisions, versions, decider] = await Promise.all([
        listDecisions(thread.id),
        listPlanVersions(adminClient(), thread.id),
        thread.bot_id ? botName(thread.bot_id) : null,
      ]);
      return {
        version: plan.version,
        sha256: plan.sha256,
        html: plan.html,
        summary: plan.summary,
        content: contentOf(plan.spec),
        approvedVersion: thread.approved_plan_version,
        versions,
        decisions: decisions.map(({ actor_kind, ...decision }) => ({ ...decision, by: actor_kind === "bot" ? ("bot" as const) : ("owner" as const), name: actor_kind === "bot" ? decider : null })),
      };
    },

    async submitPlan(bot: BotIdentity, threadId: string, content: PlanContent, baseCommit?: string) {
      const stored = await load(bot, threadId);
      if (stored.waiting_for !== "approval") throw refusal("invalid_state", stored);
      return submitted(await translated(submitPlan(stored, content, { kind: "bot", id: bot.id }, baseCommit)), stored.state);
    },

    // The same as the owner on the page of the plan. The flow is prepared before the decision, so that a plan that cannot
    // be one is not approved as one. One that is approved already only starts, as "Run as a flow" does there.
    async approve(bot: BotIdentity, threadId: string, plan: { version: number; sha256: string }, { note, wanted, asFlow, follow, idempotencyKey }: ApprovalOfBot) {
      const stored = await load(bot, threadId);
      const approved = stored.approved_plan_version === plan.version && stored.approved_plan_sha256 === plan.sha256;
      if (asFlow && approved) {
        const flow = await flowOf(bot, stored, plan.version, { wanted, follow, idempotencyKey });
        const [decision] = (await listDecisions(threadId)).filter(({ action }) => action === "approve");
        const approvedBy = decision?.actor_kind === "bot" ? await botName(bot.id) : "owner";
        return { thread: present(stored), approvedBy, onBehalfOf: null, delegationId: null, runId: await flowWork(flow.start()) };
      }
      const flow = asFlow ? await flowOf(bot, stored, plan.version, { note: note ?? "", wanted, follow, idempotencyKey }) : null;
      const { thread, decidedBy, onBehalfOf, delegationId } = await decide(bot, stored, plan, { decision: "approved", note, wanted, follow, handOver: flow ? HANDED_OVER : undefined });
      return { thread, approvedBy: decidedBy, onBehalfOf, delegationId, runId: flow && (await flowWork(flow.start(), NOT_STARTED)) };
    },

    async requestChanges(bot: BotIdentity, threadId: string, version: number, comments: PlanComment[]) {
      const stored = await load(bot, threadId);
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

    async reply(bot: BotIdentity, threadId: string, message: string, { wanted: asked, follow, idempotencyKey, accounts }: { wanted: WantedModel; follow: boolean; idempotencyKey?: string; accounts: NamedAccount }) {
      const { account, wanted } = await readAccount(bot, accounts, asked);
      await load(bot, threadId);
      if (account) await accountWork(chooseForThread(bot.ownerId, threadId, account));
      const sent = await translated(
        core.send(threadId, { message, ...wanted, follow, idempotency_key: idempotencyKey }, { kind: "bot", id: bot.id }),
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
