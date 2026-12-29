import "server-only";
import type { RoutedThread, ThreadQueue } from "@/lib/contracts/pr9";
import { adminClient } from "@/lib/supabase/admin";
import { turnPrompt } from "./prompt";
import type { HistoryEntry, Thread } from "./types";

const LOST_AFTER = "10 minutes";
const DEFAULT_MODEL = "sonnet";

const routed = (thread: Thread): RoutedThread => ({
  id: thread.id,
  stateVersion: thread.state_version,
  profile: thread.profile,
  access: thread.access,
  needsApproval:
    thread.ask_first &&
    (thread.approved_plan_version === null ||
      thread.approved_plan_version !== thread.latest_plan_version),
});

export function threadQueue(changed: () => void): ThreadQueue {
  const admin = adminClient();

  async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
    const { data, error } = await admin.rpc(name, args);
    if (error) throw new Error(`${name} failed: ${error.code}`);
    return data as T;
  }

  async function changing(name: string, args: Record<string, unknown>) {
    const done = await call<boolean>(name, args);
    if (done) changed();
    return done;
  }

  async function prompt(thread: Thread) {
    const { data, error } = await admin
      .from("thread_history")
      .select("action, detail")
      .eq("thread_id", thread.id)
      .order("state_version")
      .returns<Pick<HistoryEntry, "action" | "detail">[]>();
    if (error) throw new Error(`Loading the thread history failed: ${error.code}`);
    return turnPrompt(thread.prompt, data);
  }

  return {
    async current(threadId) {
      const { data, error } = await admin
        .from("threads")
        .select("state_version, profile")
        .eq("id", threadId)
        .maybeSingle<Pick<Thread, "state_version" | "profile">>();
      if (error) throw new Error(`Loading the thread failed: ${error.code}`);
      return data && { stateVersion: data.state_version, profile: data.profile };
    },

    async reserve({ limit, until }) {
      const [thread] = await call<Thread[]>("reserve_thread", {
        p_limit: limit,
        p_until: until.toISOString(),
      });
      return thread ? routed(thread) : null;
    },

    release: (threadId, stateVersion) =>
      call("release_thread", { p_thread_id: threadId, p_state_version: stateVersion }),

    hold: (until) => call("hold_dispatch", { p_until: until.toISOString() }),

    async start(threadId, stateVersion) {
      const [thread] = await call<Thread[]>("start_turn", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
      });
      if (!thread) return null;
      return {
        ...routed(thread),
        turnId: String(thread.state_version),
        prompt: await prompt(thread),
        model: thread.model === "opus" ? "opus" : DEFAULT_MODEL,
      };
    },

    async startSave(threadId, stateVersion, codeHash) {
      const turnId = await call<string | null>("start_save", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
        p_code_hash: codeHash,
      });
      return turnId === null ? null : { turnId };
    },

    heartbeat: (threadId, stateVersion) =>
      call("beat_turn", { p_thread_id: threadId, p_state_version: stateVersion }),

    finish: (threadId, stateVersion, response, outputs) =>
      changing("finish_turn", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
        p_response: response,
        p_outputs: outputs,
      }),

    fail: (threadId, stateVersion, failure) =>
      changing("fail_turn", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
        p_failure: failure,
      }),

    async failLost() {
      if (await call<number>("fail_lost_turns", { p_older_than: LOST_AFTER })) changed();
    },
  };
}
