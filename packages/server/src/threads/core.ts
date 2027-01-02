import { call, row, rows } from "../database/client";
import { nothing, sql } from "../database/sql";
import { chooseModel } from "@anvil/protocol";
import { DatabaseError } from "../passing";
import { changedChoice, choiceArgs, choiceOf } from "./choice";
import { choiceOfProject } from "./stored-choice";
import type {
  Actor,
  Caller,
  ListedThread,
  NewMessage,
  NewThread,
  Placing,
  SentMessage,
  Thread,
  ThreadState,
  Transition,
} from "./types";

const RULE_ERRORS = [
  "not_found",
  "invalid_input",
  "invalid_state",
  "version_conflict",
  "idempotency_conflict",
  "approval_pending",
  "stale_plan",
  "actor_not_allowed",
  "other_agent",
  "owned_by_recipe",
] as const;

export type ThreadErrorCode = (typeof RULE_ERRORS)[number] | "internal";

export class ThreadError extends Error {
  readonly code: ThreadErrorCode;
  readonly currentState: ThreadState | null;

  constructor(code: ThreadErrorCode, currentState: ThreadState | null = null, cause?: unknown) {
    super(code, { cause });
    this.name = "ThreadError";
    this.code = code;
    this.currentState = currentState;
  }
}

function toThreadError(error: unknown) {
  // The same question can work later, so it says nothing about the thread.
  if (!(error instanceof DatabaseError) || error.passes) return error;
  const rule = RULE_ERRORS.find((code) => code === error.rule);
  if (error.code === "P0001" && rule) return new ThreadError(rule, (error.detail as ThreadState | null) || null, error);
  if (/^(22|23502|23514)/.test(error.code ?? "")) return new ThreadError("invalid_input", null, error);
  return new ThreadError("internal", null, error);
}

export const ruled = <T>(work: Promise<T>): Promise<T> =>
  work.catch((error) => {
    throw toThreadError(error);
  });

// The messages that did not reach its agent yet.
const UNDELIVERED = sql`
  (select coalesce(json_agg(m order by m.created_at), '[]') from (
    select id, message, created_at from thread_messages where thread_id = t.id and delivered_at is null and removed_at is null
  ) m) as undelivered`;

// The ones of a list say less, because a bot asks for it again and again: not their prompts and workflows, and of the Claude
// account only what it is now.
const LISTED = sql`
  t.id, t.title, t.project_id, t.state, t.state_version, t.waiting_for, t.response, t.outputs, t.failure, t.follow, t.settled_at, t.model, t.effort, t.fast,
  machine_report(t) as machine_report, next_claude(t) as claude, models_used(t) as models_used, ${UNDELIVERED}`;

const seenBy = (viewer: Actor) =>
  viewer.kind === "system" ? nothing : viewer.kind === "bot" ? sql`and t.bot_id = ${viewer.id}` : sql`and t.owner_id = ${viewer.id}`;

export function createThreadCore() {
  async function get(threadId: string, viewer: Actor): Promise<Thread> {
    const thread = await ruled(row<Thread>("Loading the thread", sql`
      select t.*, machine_report(t) as machine_report, claude(t) as claude, models_used(t) as models_used, ${UNDELIVERED}
      from threads t where t.id = ${threadId} and not hidden(t) ${seenBy(viewer)}`));
    if (!thread) throw new ThreadError("not_found");
    return thread;
  }

  // While a recipe run is open, only the run continues its threads.
  async function getFree(threadId: string, viewer: Actor) {
    const thread = await get(threadId, viewer);
    const { recipe_run_id: runId, state } = thread;
    if (!runId) return thread;
    const run = await ruled(row<{ state: ThreadState }>("Loading the run of the thread", sql`select state from recipe_runs where id = ${runId}`));
    if (!["done", "failed", "canceled"].includes(run!.state)) throw new ThreadError("owned_by_recipe", state);
    return thread;
  }

  return {
    get,

    async create(input: NewThread, caller: Caller): Promise<Thread> {
      const choice = chooseModel(await choiceOfProject(input.project_id), input);
      const create = () => call<Thread>("create_thread", {
        p_prompt: input.prompt,
        p_profile: "code",
        p_client_id: caller.kind === "bot" ? caller.id : null,
        p_owner_id: caller.kind === "owner" ? caller.id : null,
        p_project_id: input.project_id,
        p_title: input.title,
        p_access: input.access,
        p_ask_first: input.ask_first,
        ...choiceArgs(choice),
        p_idempotency_key: input.idempotency_key,
        p_repository: input.repository,
        p_delivery: input.delivery,
        p_attachments: input.attachments,
        p_claude_account_id: input.claude_account_id,
        p_follow: input.follow,
      });
      const made = create().catch((error) => {
        // The same thread was asked for twice at once, and the other one made it. Asking again finds it.
        if (error instanceof DatabaseError && error.code === "23505" && input.idempotency_key) return create();
        throw error;
      });
      return ruled(made);
    },

    async send(threadId: string, input: NewMessage, sender: Caller): Promise<SentMessage> {
      const thread = await getFree(threadId, sender);
      return ruled(call<SentMessage>("send_message", {
        p_thread_id: threadId,
        p_message: input.message,
        p_actor_kind: sender.kind,
        p_actor_id: sender.kind === "bot" ? sender.id : null,
        ...choiceArgs(changedChoice(choiceOf(thread), input)),
        p_attachments: input.attachments,
        p_idempotency_key: input.idempotency_key,
        p_follow: input.follow,
      }));
    },

    // Its owner only learns here whether the agent still had to read it, or that its worker has to say so.
    async remove(threadId: string, messageId: string, ownerId: string): Promise<"removed" | "removing" | "read"> {
      await getFree(threadId, { kind: "owner", id: ownerId });
      return ruled(call("remove_message", { p_thread_id: threadId, p_message_id: messageId, p_owner_id: ownerId }));
    },

    async isDelivered(messageId: string): Promise<boolean> {
      const message = await ruled(row<Pick<SentMessage, "delivered_at">>("Loading the message", sql`select delivered_at from thread_messages where id = ${messageId}`));
      return message!.delivered_at !== null;
    },

    async transition(
      threadId: string,
      { action, ...detail }: Transition,
      actor: Actor,
      expectedVersion?: number,
    ): Promise<Thread> {
      if (actor.kind === "owner") await get(threadId, actor);
      return ruled(call<Thread>("transition_thread", {
        p_thread_id: threadId,
        p_action: action,
        p_actor_kind: actor.kind,
        p_actor_id: actor.kind === "bot" ? actor.id : null,
        p_expected_version: expectedVersion,
        p_detail: detail,
      }));
    },

    async place(threadId: string, placing: Placing, caller: Caller): Promise<Thread> {
      await get(threadId, caller);
      return ruled(call<Thread>("place_thread", { p_thread_id: threadId, p_place: placing, p_because: caller.kind }));
    },

    listOpen: (viewer: Actor) =>
      ruled(rows<ListedThread>("Loading the open threads", sql`
        select ${LISTED} from threads t
        where t.state in ('queued', 'running', 'waiting') and not hidden(t) ${seenBy(viewer)} order by t.created_at`)),
  };
}
