import "server-only";
import type { Agent, AgentModel, Attachment, Environment, Failure, GrantedStep, LossEvidence, LostJournal, ModelChoice, StoredChoice, Vitals } from "@anvil/protocol";
import { adminClient } from "@/lib/supabase/admin";
import { readPlan } from "@/lib/plans/store";
import { DEFAULT_WORKFLOW, type Workflow } from "@/lib/workflow/declaration";
import { turnSteps } from "@/lib/workflow/turn";
import { CHOICE, choiceOf } from "./choice";
import { attachmentsOf, pendingEntries, versionOfLastTurn, type Entry } from "./prompt";
import type { SentMessage, Thread, ThreadAccess } from "./types";

export type QueuedThread = {
  id: string;
  ownerId: string;
  stateVersion: number;
  access: ThreadAccess;
  workflow: Workflow | null;
  environment: Environment | null;
  rehearsedAwsError: string | null;
};

// The account of a turn. A Claude account without a secret of its own is the default one.
export type AccountOfTurn = { name: string; secret_arn: string | null };

export type RunningThread = QueuedThread & {
  workflow: Workflow;
  ownerId: string;
  projectId: string | null;
  recipeRunId: string | null;
  turnId: string;
  steps: GrantedStep[];
  choice: ModelChoice;
  attachments: Attachment[];
  messages: SentMessage[];
  agent: Agent;
  agentModel: string | null;
  // Null for OpenCode when its person has none: then it has its free models.
  account: AccountOfTurn | null;
};

type Beat = { working: boolean; desktop: boolean; controlled: boolean; crash?: "worker" | "machine" | null };

type Exchange = Beat & { messages: SentMessage[]; state?: Thread["state"]; state_version?: number };

type Where = Pick<Thread, "state"> & { stateVersion: number };

type Approvable = Pick<Thread, "ask_first" | "latest_plan_version" | "approved_plan_version" | "workflow">;

// A thread that was asked for a plan first owes one until the first is approved, unless its workflow asks for one anyway.
const needsApproval = ({ ask_first, latest_plan_version: latest, approved_plan_version: approved, workflow }: Approvable) =>
  approved !== latest || (ask_first && approved === null && !(workflow ?? DEFAULT_WORKFLOW).steps.some((step) => "approval" in step));

const queued = (thread: Thread): QueuedThread => ({
  id: thread.id,
  ownerId: thread.owner_id,
  stateVersion: thread.state_version,
  access: thread.access,
  workflow: thread.workflow,
  environment: thread.environment,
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

  async function accountOf(threadId: string, stateVersion: number) {
    const { data, error } = await admin
      .from("claude_turns")
      .select("account:claude_accounts(name, secret_arn)")
      .eq("thread_id", threadId)
      .eq("state_version", stateVersion)
      .maybeSingle<{ account: AccountOfTurn }>();
    if (error) throw new Error(`Loading the account of the turn failed: ${error.code}`);
    return data?.account ?? null;
  }

  const exchangeMessages = (threadId: string, stateVersion: number, delivered: string[] = []) =>
    call<SentMessage[]>("exchange_messages", {
      p_thread_id: threadId,
      p_state_version: stateVersion,
      p_delivered: delivered,
    });

  async function stepsOf(thread: Thread, history: Entry[]) {
    const entries = pendingEntries(history);
    // A message to a plan that waits is about its last version, and has no decision.
    const about = entries.find(({ action }) => action === "approve" || action === "request_changes") ?? entries.findLast(({ action }) => action === "propose");
    const written = about ? await readPlan(admin, thread.id, Number(about.detail.plan_version)) : null;
    if (about?.action === "approve" && written?.sha256 !== about.detail.plan_sha256) {
      throw new Error("The approved plan does not match its approval");
    }
    const plan = about?.action === "approve" || written?.created_by_kind !== "system" ? written : null;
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
        .select(`state, state_version, ask_first, latest_plan_version, approved_plan_version, workflow, workflow_step, ${CHOICE}`)
        .eq("id", threadId)
        .maybeSingle<Pick<Thread, "state" | "state_version" | "workflow_step" | "agent"> & StoredChoice & Approvable>();
      if (error) throw new Error(`Loading the thread failed: ${error.code}`);
      if (!data) return null;
      const step = data.workflow?.steps[data.workflow_step];
      return {
        state: data.state,
        stateVersion: data.state_version,
        choice: choiceOf(data),
        agent: data.agent,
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

    adoptEnvironment: (threadId: string, environment: Environment) =>
      call<void>("set_environment", { p_thread_id: threadId, p_environment: environment }),

    accountOf,

    offers: (threadId: string, stateVersion: number, models: AgentModel[]) =>
      call<void>("record_agent_models", { p_thread_id: threadId, p_state_version: stateVersion, p_models: models }),

    // What the turn found out about its account. One that is out of limit holds back the threads that use it, and no others.
    reportClaude: (threadId: string, stateVersion: number, state: "connected" | "session_failed" | "out_of_limit", problem?: string, until?: Date) =>
      call<void>("report_claude_account", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
        p_state: state,
        p_until: until?.toISOString() ?? null,
        p_problem: problem ?? null,
      }),

    async start(threadId: string, stateVersion: number, by: "boot" | "waiting"): Promise<RunningThread | null> {
      const [thread] = await call<Thread[]>(by === "boot" ? "start_turn" : "take_turn", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
      });
      if (!thread) return null;
      const [history, sent, account] = await Promise.all([historyOf(thread), messagesOf(thread.id), accountOf(thread.id, thread.state_version)]);
      const steps = await stepsOf(thread, history);
      // The conversation of a turn that lost its machine may be gone, and its messages with it.
      const lastTurn = versionOfLastTurn(history);
      const inDoubt = sent.filter(({ delivered_version: version }) => version !== null && version > lastTurn);
      await beat(thread.id, thread.state_version, steps[0]?.index);
      return {
        ...queued(thread),
        workflow: thread.workflow ?? DEFAULT_WORKFLOW,
        ownerId: thread.owner_id,
        projectId: thread.project_id,
        recipeRunId: thread.recipe_run_id,
        turnId: String(thread.state_version),
        steps,
        choice: choiceOf(thread),
        attachments: [...history.flatMap(attachmentsOf), ...sent.flatMap(({ attachments, removed_at }) => (removed_at ? [] : attachments))],
        agent: thread.agent,
        agentModel: thread.agent_model,
        account,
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
    async exchange(threadId: string, stateVersion: number, { step, vitals, delivered, removed }: { step?: number; vitals?: Vitals; delivered?: string[]; removed?: string[] }) {
      const { state, state_version: version, ...answer } = await call<Exchange>("exchange_beat", {
        p_thread_id: threadId,
        p_state_version: stateVersion,
        p_step: step ?? null,
        p_vitals: vitals ?? null,
        p_delivered: delivered ?? null,
        p_removed: removed ?? [],
      });
      const where: Where | null = state && version ? { state, stateVersion: version } : null;
      return { ...answer, where };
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
