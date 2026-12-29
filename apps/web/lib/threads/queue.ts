import "server-only";
import type { QueuedThread, ThreadQueue } from "@/lib/contracts/pr9";
import { adminClient } from "@/lib/supabase/admin";
import { readPlan } from "@/lib/plans/store";
import { DEFAULT_WORKFLOW } from "@/lib/workflow/declaration";
import { turnSteps } from "@/lib/workflow/turn";
import { pendingEntries, type Entry } from "./prompt";
import type { Thread } from "./types";

const DEFAULT_MODEL = "sonnet";

type Approvable = Pick<Thread, "ask_first" | "latest_plan_version" | "approved_plan_version">;

const needsApproval = (thread: Approvable) =>
  thread.latest_plan_version === null
    ? thread.ask_first
    : thread.approved_plan_version !== thread.latest_plan_version;

const queued = (thread: Thread): QueuedThread => ({
  id: thread.id,
  stateVersion: thread.state_version,
  access: thread.access,
  workflow: thread.workflow,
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

  async function beat(threadId: string, stateVersion: number, step?: number) {
    const [reply] = await call<{ working: boolean; desktop: boolean }[]>("beat_worker", {
      p_thread_id: threadId,
      p_state_version: stateVersion,
      p_step: step ?? null,
    });
    return reply ?? { working: false, desktop: false };
  }

  async function stepsOf(thread: Thread) {
    const { data: history, error } = await admin
      .from("thread_history")
      .select("action, detail")
      .eq("thread_id", thread.id)
      .order("state_version")
      .returns<Entry[]>();
    if (error) throw new Error(`Loading the thread history failed: ${error.code}`);

    const approval = pendingEntries(history).find(({ action }) => action === "approve")?.detail;
    const plan = approval ? await readPlan(admin, thread.id, Number(approval.plan_version)) : null;
    if (approval && plan?.sha256 !== approval.plan_sha256) {
      throw new Error("The approved plan does not match its approval");
    }
    return turnSteps({
      prompt: thread.prompt,
      history,
      plan,
      workflow: thread.workflow ?? DEFAULT_WORKFLOW,
      currentStep: thread.workflow_step,
      needsApproval: needsApproval(thread),
    });
  }

  return {
    async current(threadId) {
      const { data, error } = await admin
        .from("threads")
        .select(
          "state, state_version, ask_first, latest_plan_version, approved_plan_version, workflow, workflow_step",
        )
        .eq("id", threadId)
        .maybeSingle<Pick<Thread, "state" | "state_version" | "workflow" | "workflow_step"> & Approvable>();
      if (error) throw new Error(`Loading the thread failed: ${error.code}`);
      if (!data) return null;
      const step = data.workflow?.steps[data.workflow_step];
      return {
        state: data.state,
        stateVersion: data.state_version,
        needsApproval: needsApproval(data) || (step !== undefined && "approval" in step),
      };
    },

    async claim(until) {
      const [thread] = await call<Thread[]>("claim_thread", { p_until: until.toISOString() });
      return thread ? queued(thread) : null;
    },

    async postpone(threadId, stateVersion, until, error) {
      await changing("postpone_thread", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
        p_retry_at: until.toISOString(),
        p_error: error,
      });
    },

    adopt: (threadId, workflow) => call("set_workflow", { p_thread_id: threadId, p_workflow: workflow }),

    hold: (until) => call("hold_dispatch", { p_until: until.toISOString() }),

    async start(threadId, stateVersion) {
      const [thread] = await call<Thread[]>("start_turn", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
      });
      if (!thread) return null;
      const steps = await stepsOf(thread);
      await beat(thread.id, thread.state_version, steps[0]?.index);
      return {
        ...queued(thread),
        workflow: thread.workflow ?? DEFAULT_WORKFLOW,
        turnId: String(thread.state_version),
        steps,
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

    heartbeat: beat,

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
  };
}
