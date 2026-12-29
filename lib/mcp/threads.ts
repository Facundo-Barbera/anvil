import "server-only";
import {
  ThreadError,
  type Bot,
  type ErrorCode,
  type NewThread,
  type Thread,
  type ThreadCore,
} from "@/lib/contracts/pr4";
import { adminClient } from "@/lib/supabase/admin";
import { ThreadError as CoreError } from "@/lib/threads/core";
import { threadCore } from "@/lib/threads/server";
import type { Actor, Thread as StoredThread } from "@/lib/threads/types";
import { reviewUrl } from "./links";

const messages: Partial<Record<ErrorCode, string>> = {
  not_found: "There is no such thread.",
  invalid_input: "The thread core refused these values.",
  invalid_state: "The thread's current state does not allow this.",
  idempotency_conflict: "This idempotency_key was already used for a different thread.",
  approval_pending: "The thread is waiting for approval, not for a reply.",
  stale_plan: "The proposal changed. Read the latest one with plan.",
  not_delegated: "Only the owner can decide this. Send them review_url.",
};

function refusal(code: ErrorCode, thread?: StoredThread) {
  return new ThreadError(code, messages[code] ?? code, {
    currentState: thread?.state,
    reviewUrl:
      code === "not_delegated" && thread?.latest_plan_version
        ? reviewUrl(thread.id, thread.latest_plan_version)
        : undefined,
  });
}

async function translated<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!(error instanceof CoreError)) throw error;
    const code = error.code as ErrorCode;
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
      const thread = await translated(
        core.create(
          {
            prompt: input.prompt,
            profile: input.profile,
            title: input.title,
            project_id: project?.id,
            repository: project?.repository ?? undefined,
            access: input.access,
            ask_first: input.askFirst,
            model: input.model,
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

    async plan(bot, threadId, version) {
      const thread = await load(bot, threadId);
      if (!thread.latest_plan_version) {
        throw new ThreadError("no_plan", "This thread has no proposal.", { currentState: thread.state });
      }
      if (version && version > thread.latest_plan_version) {
        throw new ThreadError("version_not_found", "There is no such plan version.", {
          currentState: thread.state,
        });
      }
      throw new ThreadError("internal", "anvil does not store the text of proposals yet.", {
        currentState: thread.state,
      });
    },

    async approve(bot, threadId) {
      throw refusal("not_delegated", await load(bot, threadId));
    },

    async requestChanges(bot, threadId) {
      throw refusal("not_delegated", await load(bot, threadId));
    },

    async reply(bot, threadId, message) {
      return present(
        await translated(core.transition(threadId, { action: "reply", message }, actor(bot))),
      );
    },

    async artifacts(bot, threadId) {
      await load(bot, threadId);
      return { items: [], nextCursor: null };
    },

    async cancel(bot, threadId, reason) {
      return present(
        await translated(core.transition(threadId, { action: "cancel", reason }, actor(bot))),
      );
    },
  };
}
