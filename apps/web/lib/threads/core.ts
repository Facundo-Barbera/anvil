import { agentNames, chooseModel, ModelChoiceError } from "@anvil/protocol";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { agentArgs, CHOICE, changedChoice, choiceArgs, choiceOf, choiceOfProject, wantsModel } from "./choice";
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

export function toThreadError(error: PostgrestError) {
  const rule = RULE_ERRORS.find((code) => code === error.message);
  if (error.code === "P0001" && rule) {
    return new ThreadError(rule, (error.details as ThreadState | null) || null, error);
  }
  if (/^(22|23502|23514)/.test(error.code)) return new ThreadError("invalid_input", null, error);
  return new ThreadError("internal", null, error);
}

// A thread with the messages that did not reach its agent yet.
const THREAD = "*, machine_report, claude, models_used, undelivered:thread_messages(id, message, created_at)";

// The ones of a list say less, because a bot asks for it again and again: not their prompts and workflows, and of the Claude
// account only what it is now.
const LISTED = `id, title, project_id, state, state_version, waiting_for, response, outputs, failure, settled_at, ${CHOICE}, machine_report, claude:next_claude, models_used, undelivered:thread_messages(id, message, created_at)`;

export function createThreadCore(client: SupabaseClient) {
  async function get(threadId: string, viewer: Actor): Promise<Thread> {
    let query = client
      .from("threads")
      .select(THREAD)
      .eq("id", threadId)
      .is("hidden", false)
      .is("undelivered.delivered_at", null)
      .is("undelivered.removed_at", null)
      .order("created_at", { referencedTable: "undelivered" });
    if (viewer.kind === "bot") query = query.eq("bot_id", viewer.id);
    if (viewer.kind === "owner") query = query.eq("owner_id", viewer.id);

    const { data, error } = await query.maybeSingle();
    if (error) throw toThreadError(error);
    if (!data) throw new ThreadError("not_found");
    return data;
  }

  // While a recipe run is open, only the run continues its threads.
  async function getFree(threadId: string, viewer: Actor) {
    const thread = await get(threadId, viewer);
    const { recipe_run_id: runId, state } = thread;
    if (!runId) return thread;
    const { data, error } = await client.from("recipe_runs").select("state").eq("id", runId).single<{ state: ThreadState }>();
    if (error) throw toThreadError(error);
    if (!["done", "failed", "canceled"].includes(data.state)) throw new ThreadError("owned_by_recipe", state);
    return thread;
  }

  return {
    get,

    async create(input: NewThread, caller: Caller): Promise<Thread> {
      const choice = chooseModel(await choiceOfProject(client, input.project_id), input);
      const create = () => client.rpc("create_thread", {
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
        ...agentArgs(input),
      });
      let { data, error } = await create();
      // The same thread was asked for twice at once, and the other one made it. Asking again finds it.
      if (error?.code === "23505" && input.idempotency_key) ({ data, error } = await create());
      if (error) throw toThreadError(error);
      return data;
    },

    async send(threadId: string, input: NewMessage, sender: Caller): Promise<SentMessage> {
      const thread = await getFree(threadId, sender);
      const isClaude = thread.agent === "claude";
      if (isClaude ? input.agent_model : wantsModel(input)) {
        throw new ModelChoiceError(`This thread works with ${agentNames[thread.agent]}, and it keeps its agent. Name its model with ${isClaude ? "model" : "agent_model"}.`);
      }
      const { data, error } = await client.rpc("send_message", {
        p_thread_id: threadId,
        p_message: input.message,
        p_actor_kind: sender.kind,
        p_actor_id: sender.kind === "bot" ? sender.id : null,
        ...choiceArgs(isClaude ? changedChoice(choiceOf(thread), input) : null),
        p_agent_model: input.agent_model ?? null,
        p_attachments: input.attachments,
        p_idempotency_key: input.idempotency_key,
      });
      if (error) throw toThreadError(error);
      return data;
    },

    // Its owner only learns here whether the agent still had to read it, or that its worker has to say so.
    async remove(threadId: string, messageId: string, ownerId: string): Promise<"removed" | "removing" | "read"> {
      await getFree(threadId, { kind: "owner", id: ownerId });
      const { data, error } = await client.rpc("remove_message", { p_thread_id: threadId, p_message_id: messageId, p_owner_id: ownerId });
      if (error) throw toThreadError(error);
      return data;
    },

    async isDelivered(messageId: string): Promise<boolean> {
      const { data, error } = await client
        .from("thread_messages")
        .select("delivered_at")
        .eq("id", messageId)
        .single<Pick<SentMessage, "delivered_at">>();
      if (error) throw toThreadError(error);
      return data.delivered_at !== null;
    },

    async transition(
      threadId: string,
      { action, ...detail }: Transition,
      actor: Actor,
      expectedVersion?: number,
    ): Promise<Thread> {
      if (actor.kind === "owner") await get(threadId, actor);
      const { data, error } = await client.rpc("transition_thread", {
        p_thread_id: threadId,
        p_action: action,
        p_actor_kind: actor.kind,
        p_actor_id: actor.kind === "bot" ? actor.id : null,
        p_expected_version: expectedVersion,
        p_detail: detail,
      });
      if (error) throw toThreadError(error);
      return data;
    },

    async place(threadId: string, placing: Placing, caller: Caller): Promise<Thread> {
      await get(threadId, caller);
      const { data, error } = await client.rpc("place_thread", { p_thread_id: threadId, p_place: placing, p_because: caller.kind });
      if (error) throw toThreadError(error);
      return data;
    },

    async listOpen(viewer: Actor): Promise<ListedThread[]> {
      let query = client
        .from("threads")
        .select(LISTED)
        .in("state", ["queued", "running", "waiting"])
        .is("hidden", false)
        .is("undelivered.delivered_at", null)
        .is("undelivered.removed_at", null)
        .order("created_at", { referencedTable: "undelivered" })
        .order("created_at");
      if (viewer.kind === "bot") query = query.eq("bot_id", viewer.id);
      if (viewer.kind === "owner") query = query.eq("owner_id", viewer.id);

      const { data, error } = await query.overrideTypes<ListedThread[], { merge: false }>();
      if (error) throw toThreadError(error);
      return data;
    },
  };
}
