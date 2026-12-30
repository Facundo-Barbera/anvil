import "server-only";
import type { Attachment, Failure, GrantedStep, LossEvidence, LostJournal, Model, Vitals } from "@anvil/protocol";
import { adminClient } from "@/lib/supabase/admin";
import { readPlan } from "@/lib/plans/store";
import { DEFAULT_WORKFLOW, type Workflow } from "@/lib/workflow/declaration";
import { turnSteps } from "@/lib/workflow/turn";
import { attachmentsOf, modelOf, pendingEntries, versionOfLastTurn, type Entry } from "./prompt";
import type { SentMessage, Thread, ThreadAccess } from "./types";

export type QueuedThread = {
  id: string;
  stateVersion: number;
  access: ThreadAccess;
  workflow: Workflow | null;
  rehearsedAwsError: string | null;
};

export type RunningThread = QueuedThread & {
  workflow: Workflow;
  turnId: string;
  steps: GrantedStep[];
  model: Model;
  attachments: Attachment[];
  messages: SentMessage[];
};

type Beat = { working: boolean; desktop: boolean; controlled: boolean; crash?: "worker" | "machine" | null };

type Exchange = Beat & { messages: SentMessage[]; state?: Thread["state"]; state_version?: number };

type Where = Pick<Thread, "state"> & { stateVersion: number };

// How often the machines that wait are looked after.
const LOOK_AGAIN = 2_000;

type Approvable = Pick<Thread, "latest_plan_version" | "approved_plan_version">;

const needsApproval = (thread: Approvable) => thread.approved_plan_version !== thread.latest_plan_version;

const queued = (thread: Thread): QueuedThread => ({
  id: thread.id,
  stateVersion: thread.state_version,
  access: thread.access,
  workflow: thread.workflow,
  rehearsedAwsError: thread.rehearsed_aws_error,
});

export function threadQueue(changed: () => void) {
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

  async function beat(threadId: string, stateVersion: number, step?: number, vitals?: Vitals) {
    const [reply] = await call<Beat[]>("beat_worker", {
      p_thread_id: threadId,
      p_state_version: stateVersion,
      p_step: step ?? null,
      p_vitals: vitals ?? null,
    });
    return reply ?? { working: false, desktop: false, controlled: false };
  }

  // All the machines that wait on this server are looked after with one question.
  let next: { ids: Set<string>; answer: Promise<Map<string, Where>> } | null = null;

  async function look() {
    await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN));
    const ids = [...(next?.ids ?? [])];
    next = null;
    const { data, error } = await admin.from("threads").select("id, state, state_version").in("id", ids).returns<Pick<Thread, "id" | "state" | "state_version">[]>();
    if (error) throw new Error(`Looking after the waiting threads failed: ${error.code}`);
    return new Map(data.map(({ id, state, state_version: stateVersion }) => [id, { state, stateVersion }]));
  }

  async function historyOf(thread: Thread) {
    const { data: history, error } = await admin
      .from("thread_history")
      .select("action, detail, state_version")
      .eq("thread_id", thread.id)
      .order("state_version")
      .returns<Entry[]>();
    if (error) throw new Error(`Loading the thread history failed: ${error.code}`);
    return history;
  }

  async function messagesOf(threadId: string) {
    const { data, error } = await admin
      .from("thread_messages")
      .select("*")
      .eq("thread_id", threadId)
      .order("created_at")
      .returns<SentMessage[]>();
    if (error) throw new Error(`Loading the messages failed: ${error.code}`);
    return data;
  }

  const exchangeMessages = (threadId: string, stateVersion: number, delivered: string[] = []) =>
    call<SentMessage[]>("exchange_messages", {
      p_thread_id: threadId,
      p_state_version: stateVersion,
      p_delivered: delivered,
    });

  async function stepsOf(thread: Thread, history: Entry[]) {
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
    async current(threadId: string) {
      const { data, error } = await admin
        .from("threads")
        .select("state, state_version, latest_plan_version, approved_plan_version, workflow, workflow_step")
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

    async claim(until: Date) {
      const [thread] = await call<Thread[]>("claim_thread", { p_until: until.toISOString() });
      return thread ? queued(thread) : null;
    },

    async postpone(threadId: string, stateVersion: number, until: Date, error: string | null, noRoom: string | null = null) {
      await changing("postpone_thread", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
        p_retry_at: until.toISOString(),
        p_error: error,
        p_no_room: noRoom,
      });
    },

    adopt: (threadId: string, workflow: Workflow) => call<void>("set_workflow", { p_thread_id: threadId, p_workflow: workflow }),

    hold: (until: Date) => call<void>("hold_dispatch", { p_until: until.toISOString() }),

    async start(threadId: string, stateVersion: number, by: "boot" | "waiting"): Promise<RunningThread | null> {
      const [thread] = await call<Thread[]>(by === "boot" ? "start_turn" : "take_turn", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
      });
      if (!thread) return null;
      const [history, sent] = await Promise.all([historyOf(thread), messagesOf(thread.id)]);
      const steps = await stepsOf(thread, history);
      // The conversation of a turn that lost its machine may be gone, and its messages with it.
      const lastTurn = versionOfLastTurn(history);
      const inDoubt = sent.filter(({ delivered_version: version }) => version !== null && version > lastTurn);
      await beat(thread.id, thread.state_version, steps[0]?.index);
      return {
        ...queued(thread),
        workflow: thread.workflow ?? DEFAULT_WORKFLOW,
        turnId: String(thread.state_version),
        steps,
        model: modelOf(history, sent, thread.model),
        attachments: [...history.flatMap(attachmentsOf), ...sent.flatMap(({ attachments }) => attachments)],
        messages: [...inDoubt, ...(await exchangeMessages(thread.id, thread.state_version))],
      };
    },

    async startSave(threadId: string, stateVersion: number, codeHash: string) {
      const turnId = await call<string | null>("start_save", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
        p_code_hash: codeHash,
      });
      return turnId === null ? null : { turnId };
    },

    recordSave: (threadId: string, error: string | null) => call<void>("record_save", { p_thread_id: threadId, p_error: error }),

    heartbeat: beat,

    // One heartbeat, and with `delivered` also the messages. It says where the thread is, too.
    async exchange(threadId: string, stateVersion: number, { step, vitals, delivered }: { step?: number; vitals?: Vitals; delivered?: string[] }) {
      const { state, state_version: version, ...answer } = await call<Exchange>("exchange_beat", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
        p_step: step ?? null,
        p_vitals: vitals ?? null,
        p_delivered: delivered ?? null,
      });
      const where: Where | null = state && version ? { state, stateVersion: version } : null;
      return { ...answer, where };
    },

    // Where a thread is at the next look, or null when there is no such thread.
    async whereNext(threadId: string) {
      next ??= { ids: new Set(), answer: look() };
      next.ids.add(threadId);
      return (await next.answer).get(threadId) ?? null;
    },

    async hasUndelivered(threadId: string) {
      return (await messagesOf(threadId)).some(({ delivered_at }) => delivered_at === null);
    },

    finish: (threadId: string, stateVersion: number, response: string, outputs: Record<string, unknown>) =>
      changing("finish_turn", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
        p_response: response,
        p_outputs: outputs,
      }),

    recordJournal: (threadId: string, { turn, lines, endedAt }: LostJournal) =>
      call<void>("record_lost_journal", {
        p_thread_id: threadId,
        p_state_version: turn,
        p_journal: lines,
        p_ended_at: endedAt,
      }),

    recordEvidence: (machineId: string, evidence: LossEvidence) =>
      call<void>("record_loss_evidence", { p_machine_id: machineId, p_evidence: evidence }),

    recordStop: (machineId: string, threadId: string) =>
      changing("record_stop", { p_machine_id: machineId, p_thread_id: threadId }),

    fail: (threadId: string, stateVersion: number, failure: Failure) =>
      changing("fail_turn", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
        p_failure: failure,
      }),
  };
}

export type ThreadQueue = ReturnType<typeof threadQueue>;
