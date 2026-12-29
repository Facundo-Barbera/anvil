import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type {
  Actor,
  Caller,
  HistoryEntry,
  NewThread,
  Thread,
  ThreadEvent,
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
  "not_delegated",
  "actor_not_allowed",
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

export function createThreadCore(client: SupabaseClient) {
  async function get(threadId: string, viewer: Actor): Promise<Thread> {
    let query = client.from("threads").select("*").eq("id", threadId);
    if (viewer.kind === "bot") query = query.eq("client_id", viewer.id);
    if (viewer.kind === "owner") query = query.eq("owner_id", viewer.id);

    const { data, error } = await query.maybeSingle();
    if (error) throw toThreadError(error);
    if (!data) throw new ThreadError("not_found");
    return data;
  }

  return {
    get,

    async create(input: NewThread, caller: Caller): Promise<Thread> {
      const { data, error } = await client.rpc("create_thread", {
        p_prompt: input.prompt,
        p_profile: "code",
        p_client_id: caller.kind === "bot" ? caller.id : null,
        p_owner_id: caller.kind === "owner" ? caller.id : null,
        p_project_id: input.project_id,
        p_title: input.title,
        p_access: input.access,
        p_model: input.model,
        p_idempotency_key: input.idempotency_key,
        p_repository: input.repository,
        p_delivery: input.delivery,
        p_attachments: input.attachments,
      });
      if (error) throw toThreadError(error);
      return data;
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

    async listOpen(viewer: Actor): Promise<Thread[]> {
      let query = client
        .from("threads")
        .select("*")
        .in("state", ["queued", "running", "waiting"])
        .order("created_at");
      if (viewer.kind === "bot") query = query.eq("client_id", viewer.id);
      if (viewer.kind === "owner") query = query.eq("owner_id", viewer.id);

      const { data, error } = await query;
      if (error) throw toThreadError(error);
      return data;
    },

    async history(threadId: string, viewer: Actor): Promise<HistoryEntry[]> {
      await get(threadId, viewer);
      const { data, error } = await client
        .from("thread_history")
        .select("*")
        .eq("thread_id", threadId)
        .order("state_version");
      if (error) throw toThreadError(error);
      return data;
    },

    async events(threadId: string, viewer: Actor): Promise<ThreadEvent[]> {
      await get(threadId, viewer);
      const { data, error } = await client
        .from("thread_events")
        .select("*")
        .eq("thread_id", threadId)
        .order("seq");
      if (error) throw toThreadError(error);
      return data;
    },
  };
}
