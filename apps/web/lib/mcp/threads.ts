import "server-only";
import {
  ThreadError,
  type Bot,
  type ErrorCode,
  type NewThread,
  type Thread,
  type ThreadCore,
} from "@/lib/contracts/pr4";
import { decidePlan, type Decision } from "@/lib/delegation/decide";
import { hasWriteGrant, projectAccess } from "@/lib/github/write-grants";
import { readPlan, submitPlan } from "@/lib/plans/store";
import { connection } from "@/lib/router/server";
import { adminClient } from "@/lib/supabase/admin";
import { ThreadError as CoreError } from "@/lib/threads/core";
import { threadCore } from "@/lib/threads/server";
import type { Actor, Thread as StoredThread } from "@/lib/threads/types";
import { reviewUrl, WRITE_ACCESS_URL } from "./links";

const messages: Partial<Record<ErrorCode, string>> = {
  not_found: "There is no such thread.",
  invalid_input: "The thread core refused these values.",
  invalid_state: "The thread's current state does not allow this.",
  idempotency_conflict: "This idempotency_key was already used for a different thread.",
  approval_pending: "The thread is waiting for approval, not for a reply.",
  stale_plan: "The proposal changed. Read the latest one with plan.",
  revision_limit: "This thread has reached its limit of revisions.",
  own_plan: "You submitted this proposal, so only the owner can decide it. Send them review_url.",
  not_delegated: "Only the owner can decide this. Send them review_url.",
};

function refusal(code: ErrorCode, thread: StoredThread) {
  return new ThreadError(code, messages[code] ?? code, {
    currentState: thread.state,
    reviewUrl:
      (code === "not_delegated" || code === "own_plan") && thread.latest_plan_version
        ? reviewUrl(thread.id, thread.latest_plan_version)
        : undefined,
  });
}

async function translated<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!(error instanceof CoreError)) throw error;
    const code = (error.code === "version_conflict" ? "stale_plan" : error.code) as ErrorCode;
    const message = messages[code];
    if (!message) throw error;
    throw new ThreadError(code, message, { currentState: error.currentState ?? undefined });
  }
}

function present(thread: StoredThread): Thread {
  return {
    id: thread.id,
    title: thread.title,
    state: thread.state,
    stateVersion: thread.state_version,
    waitingFor: thread.waiting_for,
    question: thread.question,
    response: thread.response,
    outputs: thread.outputs,
    machine: null,
    failure: thread.failure?.message ?? null,
  };
}

const actor = (bot: Bot): Actor => ({ kind: "bot", id: bot.id });

async function findProject(bot: Bot, name: string) {
  const { data, error } = await adminClient()
    .from("projects")
    .select("id, repository")
    .eq("owner_id", bot.ownerId)
    .eq("name", name)
    .maybeSingle<{ id: string; repository: string | null }>();
  if (error) throw new Error(`Loading the project failed: ${error.code}`);
  if (!data) throw new ThreadError("project_not_found", `There is no project named ${name}.`);
  return data;
}

async function botName(bot: Bot) {
  const { data, error } = await adminClient()
    .from("clients")
    .select("name")
    .eq("id", bot.id)
    .single<{ name: string }>();
  if (error) throw new Error(`Loading the bot failed: ${error.code}`);
  return data.name;
}

async function decide(
  bot: Bot,
  thread: StoredThread,
  plan: { version: number; sha256: string },
  decision:
    | Pick<Extract<Decision, { decision: "approved" }>, "decision" | "note">
    | Pick<Extract<Decision, { decision: "changes_requested" }>, "decision" | "comments">,
) {
  const result = await decidePlan({
    actor: { kind: "bot", bot: { id: bot.id, name: await botName(bot) } },
    threadId: thread.id,
    planVersion: plan.version,
    planSha256: plan.sha256,
    ...decision,
  });
  if (!result.ok) {
    if (result.code === "unknown_section") {
      throw new ThreadError("invalid_input", "A comment names a section_id this plan version does not have.", {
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

export function botThreads(): ThreadCore {
  const core = threadCore();
  const load = (bot: Bot, threadId: string) => translated(core.get(threadId, actor(bot)));

  return {
    async create(bot: Bot, input: NewThread) {
      const project = input.project ? await findProject(bot, input.project) : null;
      if (input.access !== "none" && !project?.repository) {
        throw new ThreadError(
          "access_not_allowed",
          "Repository access needs a project that has a repository.",
        );
      }
      if (input.delivery && input.access !== "write") {
        throw new ThreadError("access_not_allowed", "Delivery needs write access.");
      }
      if (input.access === "write" && !(project && (await hasWriteGrant(project.id, bot.id)))) {
        throw new ThreadError(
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
            access: input.access,
            ask_first: input.askFirst,
            model: input.model,
            delivery: input.delivery,
            idempotency_key: input.idempotencyKey,
          },
          { kind: "bot", id: bot.id },
        ),
      );
      return present(thread);
    },

    async get(bot, threadId) {
      return present(await load(bot, threadId));
    },

    async listOpen(bot) {
      return (await translated(core.listOpen(actor(bot)))).map(present);
    },

    projects: projectAccess,

    async plan(bot, threadId, version) {
      const thread = await load(bot, threadId);
      if (!thread.latest_plan_version) {
        throw new ThreadError("no_plan", "This thread has no proposal.", { currentState: thread.state });
      }
      const exists = !version || version <= thread.latest_plan_version;
      const plan = exists ? await readPlan(adminClient(), thread.id, version) : null;
      if (!plan) {
        throw new ThreadError("version_not_found", "There is no such plan version.", {
          currentState: thread.state,
        });
      }
      return { version: plan.version, sha256: plan.sha256, html: plan.html, summary: plan.summary };
    },

    async submitPlan(bot, threadId, { content, baseCommit }) {
      const stored = await load(bot, threadId);
      const result = await translated(submitPlan(stored, content, { kind: "bot", id: bot.id }, baseCommit));
      if (!result.ok) {
        throw new ThreadError(
          "invalid_input",
          result.errors.map(({ path, message }) => (path ? `${path}: ${message}` : message)).join("\n"),
          { currentState: stored.state },
        );
      }
      return { thread: present(result.thread), version: result.version, sha256: result.sha256 };
    },

    async approve(bot, threadId, { version, sha256, note }) {
      const stored = await load(bot, threadId);
      const { thread, decidedBy, onBehalfOf, delegationId } = await decide(
        bot,
        stored,
        { version, sha256 },
        { decision: "approved", note },
      );
      if (!onBehalfOf || !delegationId) throw new Error("A bot approval has no delegation");
      return { thread, approvedBy: decidedBy, onBehalfOf, delegationId };
    },

    async requestChanges(bot, threadId, { version, comments }) {
      const stored = await load(bot, threadId);
      if (!stored.latest_plan_sha256) throw refusal("invalid_state", stored);
      if (version !== stored.latest_plan_version) throw refusal("stale_plan", stored);
      const { thread } = await decide(
        bot,
        stored,
        { version, sha256: stored.latest_plan_sha256 },
        {
          decision: "changes_requested",
          comments: comments.map(({ sectionId, text }) => ({ section_id: sectionId, text })),
        },
      );
      return thread;
    },

    async reply(bot, threadId, message) {
      return present(
        await translated(core.transition(threadId, { action: "reply", message }, actor(bot))),
      );
    },

    async artifacts(bot, threadId, filter) {
      await load(bot, threadId);
      return (await connection()?.artifacts.list(threadId, filter)) ?? { items: [], nextCursor: null };
    },

    async cancel(bot, threadId, reason) {
      return present(
        await translated(core.transition(threadId, { action: "cancel", reason }, actor(bot))),
      );
    },
  };
}
