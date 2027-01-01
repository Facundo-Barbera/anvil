import "server-only";
import type { StoredChoice } from "@anvil/protocol";
import { cache } from "react";
import { ARTIFACT_COLUMNS, type StoredArtifact } from "@/lib/artifacts";
import { LOSS_COLUMNS, type Loss } from "@/lib/machines/losses";
import { COST_COLUMNS, totalCost, type CostRow } from "@/lib/machines/cost";
import { adminClient } from "@/lib/supabase/admin";
import { serverClient } from "@/lib/supabase/server";
import { listParts, PAGE, type Row as PartRow } from "@/lib/threads/parts";
import type { Pace } from "@/lib/threads/model-calls";
import { CHOICE, choiceOf } from "@/lib/threads/choice";
import { shortTitle } from "@/lib/threads/title";
import type { Actor, ClaudeOfThread, HistoryEntry, ModelUse, SentMessage, Thread } from "@/lib/threads/types";
import { botLabel } from "@/lib/tokens/bot-name";

export type DeliveryOutput = {
  status: "kept" | "published" | "failed" | "conflict";
  commit?: string;
  branch?: string;
  code?: string;
  message?: string;
  files?: string[];
  pull_request_url?: string | null;
};

// A turn that still goes on has no `ms`: what it took so far is old when it arrives, so the page counts from the start.
type Turn = { version: number; startedAt: string; ms: number | null };

export type Named = { id: string; name: string };

export type Project = Named & StoredChoice & Pick<Thread, "agent" | "agent_model"> & { repository: string | null; deliver_to_default: boolean };

const SUMMARY =
  "id, title, state, state_version, waiting_for, updated_at, client_id, project_id, latest_plan_version, approved_plan_version, delivered:outputs->delivery, project:projects(name, access_lost_at), client:clients(name), waits_for_room, waits_for_claude, failure_code:failure->>code, undelivered:failure->delivery, recipe_run_id, place, unread, settled_at, settled_because, pinned_at, snoozed_until, used_at";
const DETAIL =
  `mark:view_mark, pace:thread_pace, claude, prompt, repository, access, delivery, ${CHOICE}, models_used, latest_plan_sha256, failure, runs_on:workflow->>runsOn, sent:thread_messages(id, message, attachments, actor_kind, actor_id, delivered_at, removing_at, removed_at, created_at, idempotency_key), lost_machines(${LOSS_COLUMNS}), machines(state, seen_at, created_at, started_at, ${COST_COLUMNS}), notices(kind, state_version), artifacts(${ARTIFACT_COLUMNS}), parts:thread_parts(state_version, seq, part)`;
const STEP = "state_version, action, created_at, never_ran:detail->never_ran";
// What only a thread that is not over yet says about itself.
const WORK = "machines(state, seen_at, created_at, started_at), notices(kind, state_version)";

const SILENT_AFTER = 2 * 60_000;
const ANSWERS_WITHIN = 60_000;

// Measured in production, from the message to the start of the work. The first is used until a machine is measured.
const NEW_MACHINE_SECONDS = 60;
const STOPPED_MACHINE_SECONDS = 25;

type Step = Pick<HistoryEntry, "state_version" | "action" | "created_at"> & { never_ran: true | null };

// Where a thread belongs, as the function place of the database says it.
// One that is only a plan never had a turn, and shows in Plans.
type Place = "current" | "snoozed" | "settled" | "run" | "plan" | "rehearsal";

type SummaryRow = Pick<
  Thread,
  | "id"
  | "title"
  | "state"
  | "state_version"
  | "waiting_for"
  | "updated_at"
  | "client_id"
  | "project_id"
  | "latest_plan_version"
  | "approved_plan_version"
> & {
  delivered: DeliveryOutput | null;
  project: { name: string; access_lost_at: string | null } | null;
  client: { name: string } | null;
  waits_for_room: { reason: string; since: string } | null;
  waits_for_claude: { name: string; until: string } | null;
  machines: { state: string; seen_at: string | null; created_at: string; started_at: string }[];
  notices: { kind: string; state_version: number }[];
  failure_code: string | null;
  undelivered: DeliveryOutput | null;
  recipe_run_id: string | null;
  place: Place;
  unread: boolean;
  settled_at: string | null;
  settled_because: "owner" | "bot" | "landed" | "inactive" | "cleanup" | null;
  pinned_at: string | null;
  snoozed_until: string | null;
  used_at: string | null;
  thread_history: Step[];
};

type Work = Pick<SummaryRow, "machines" | "notices" | "thread_history">;
const over: Work = { machines: [], notices: [], thread_history: [] };

type DetailRow = Omit<SummaryRow, "thread_history" | "machines"> &
  Pick<
    Thread,
    | "prompt"
    | "repository"
    | "access"
    | "delivery"
    | "model"
    | "effort"
    | "fast"
    | "agent"
    | "agent_model"
    | "latest_plan_sha256"
    | "failure"
  > & { mark: string | null; pace: Pace | null; claude: ClaudeOfThread; models_used: ModelUse[]; runs_on: string | null; lost_machines: Loss[]; sent: Omit<SentMessage, "model" | "effort" | "fast">[]; machines: (CostRow & Work["machines"][number])[]; artifacts: StoredArtifact[]; parts: PartRow[]; thread_history: (Step & Pick<HistoryEntry, "actor_kind" | "actor_id" | "detail">)[] };

function turnsOf(steps: Step[]): Turn[] {
  return steps.flatMap(({ action, never_ran, state_version, created_at }, index) => {
    if (action !== "start" || never_ran) return [];
    const end = steps[index + 1]?.created_at;
    return [{ version: state_version, startedAt: created_at, ms: end ? Math.max(0, Date.parse(end) - Date.parse(created_at)) : null }];
  });
}

// It only changes when another new machine starts, and every list with a queued thread asks for it. Requests at the same time
// share one question, and after a failure nobody asks again until the time is over.
const MEASURED_FOR = 5 * 60_000;
let measured: { seconds: Promise<number>; until: number } | undefined;

async function measure(earlier: number) {
  const { data, error } = await adminClient().rpc("new_machine_seconds", {}, { get: true });
  if (error) console.error("The start of new machines could not be measured", error.code);
  return error ? earlier : ((data as number | null) ?? NEW_MACHINE_SECONDS);
}

async function newMachineSeconds() {
  const now = Date.now();
  if (!measured || measured.until <= now) {
    const earlier = (await measured?.seconds) ?? NEW_MACHINE_SECONDS;
    if (!measured || measured.until <= now) measured = { seconds: measure(earlier), until: now + MEASURED_FOR };
  }
  return measured.seconds;
}

// Only a thread that waits for a machine says how long that takes, so the others do not ask.
const newMachineFor = (rows: Pick<SummaryRow, "state">[]) =>
  rows.some(({ state }) => state === "queued") ? newMachineSeconds() : NEW_MACHINE_SECONDS;

function startSeconds({ state, machines }: Pick<SummaryRow, "state" | "machines">, now: number, newMachine: number) {
  if (state !== "queued") return null;
  const machine = machines.find(({ state }) => state !== "destroyed");
  if (!machine) return newMachine;
  const seen = Date.parse(machine.seen_at ?? "") || 0;
  const on = machine.state === "starting" || machine.state === "running";
  if (on && seen > Date.parse(machine.started_at) && now - seen < ANSWERS_WITHIN) return null;
  return on && machine.created_at === machine.started_at ? newMachine : STOPPED_MACHINE_SECONDS;
}

const latest = (...times: (string | null)[]) => new Date(Math.max(...times.map((time) => Date.parse(time ?? "") || 0))).toISOString();

function summary(row: SummaryRow, newMachine: number) {
  const now = Date.now();
  const seen = row.state === "running" ? row.machines.flatMap(({ seen_at }) => (seen_at ? [Date.parse(seen_at)] : [])) : [];
  const asleep = row.snoozed_until !== null && Date.parse(row.snoozed_until) > now;
  const silentMs = seen.length ? now - Math.max(...seen) : 0;
  return {
    id: row.id,
    title: shortTitle(row.title),
    // The start of the prompt, or the whole title somebody gave.
    opening: row.title,
    state: row.state,
    version: row.state_version,
    place: row.place,
    runId: row.recipe_run_id,
    unread: row.unread,
    pinned: row.pinned_at !== null,
    settledAt: row.settled_at,
    settledBecause: row.settled_because,
    snoozedUntil: asleep ? row.snoozed_until : null,
    // What came back is as new as what just changed.
    lastAt: latest(row.updated_at, row.used_at, asleep ? null : row.snoozed_until),
    noRoom: row.waits_for_room,
    // Its account is out of limit.
    outOfLimit: row.waits_for_claude,
    // To the database a stopped thread failed. To a person it did what they asked.
    stopped: row.state === "failed" && row.failure_code === "stopped_by_owner",
    waitingFor: row.waiting_for,
    projectId: row.project_id,
    projectName: row.project?.name ?? null,
    createdByName: row.client_id === null ? "you" : (row.client ? botLabel(row.client.name) : "an unknown bot"),
    updatedAt: row.updated_at,
    latestPlan: row.latest_plan_version,
    planApproved: row.latest_plan_version !== null && row.approved_plan_version === row.latest_plan_version,
    notPushed: row.delivered?.status === "failed",
    // The files that kept the commits from the default branch.
    conflict: row.undelivered?.files ?? null,
    turns: turnsOf(row.thread_history),
    silentMs: silentMs > SILENT_AFTER ? silentMs : null,
    startSeconds: row.waits_for_room || row.waits_for_claude ? null : startSeconds(row, now, newMachine),
    longTask: row.notices.some(
      ({ kind, state_version }) => kind === "long_task" && state_version === row.state_version,
    ),
  };
}

export type ThreadSummary = ReturnType<typeof summary>;

const creators: Partial<Record<Actor["kind"], string>> = { owner: "you", system: "the thread" };

export const threads = {
  // What is not settled comes first. Rehearsals are left out unless they are asked for.
  // Every open page reads this again and again, so what belongs to a thread that works is asked only for those.
  list: cache(async (ownerId: string, rehearsals = false) => {
    const [all, working] = await Promise.all([
      adminClient()
        .from("threads")
        .select(SUMMARY)
        .eq("owner_id", ownerId)
        .in("is_rehearsal", rehearsals ? [true, false] : [false])
        .order("settled_at", { ascending: false, nullsFirst: true })
        .order("updated_at", { ascending: false })
        .returns<Omit<SummaryRow, keyof Work>[]>(),
      adminClient()
        .from("threads")
        .select(`id, ${WORK}, thread_history(${STEP})`)
        .eq("owner_id", ownerId)
        .is("hidden", false)
        .in("state", ["queued", "running", "waiting"])
        // The last step says how long it has been running. A thread has all of them.
        .order("state_version", { referencedTable: "thread_history", ascending: false })
        .limit(1, { referencedTable: "thread_history" })
        .returns<(Work & { id: string })[]>(),
    ]);
    const error = all.error ?? working.error;
    if (error) throw new Error(`Threads could not be loaded: ${error.code}`);
    const newMachine = await newMachineFor(all.data!);
    const workOf = new Map(working.data!.map((row) => [row.id, row]));
    // What "hidden" says, which the database would look up for each thread again although its project is already here.
    const shown = all.data!.filter(({ project }) => !project?.access_lost_at);
    return shown.map((row) => summary({ ...over, ...row, ...workOf.get(row.id) }, newMachine));
  }),

  // All of a thread in one question. Every page that opens asks it for several threads.
  async get(ownerId: string, threadId: string) {
    const { data, error } = await adminClient()
      .from("threads")
      .select(`${SUMMARY}, ${DETAIL}, thread_history(${STEP}, actor_kind, actor_id, detail)`)
      .eq("id", threadId)
      .eq("owner_id", ownerId)
      .is("hidden", false)
      .order("state_version", { referencedTable: "thread_history" })
      .order("created_at", { referencedTable: "sent" })
      .order("seq", { referencedTable: "artifacts" })
      .order("state_version", { referencedTable: "parts" })
      .order("seq", { referencedTable: "parts" })
      .maybeSingle<DetailRow>();
    if (error) throw new Error(`The thread could not be loaded: ${error.code}`);
    if (!data) return null;
    const byBots = [...data.thread_history, ...data.sent].some(({ actor_kind }) => actor_kind === "bot");
    const [bots, parts] = await Promise.all([
      byBots ? directory.bots() : [],
      data.parts.length < PAGE ? data.parts : listParts(threadId),
    ]);

    const nameOf = ({ actor_kind, actor_id }: Pick<HistoryEntry, "actor_kind" | "actor_id">) => {
      if (actor_kind === "system") return null;
      if (actor_kind === "owner") return "You";
      const bot = bots.find(({ id }) => id === actor_id);
      return bot ? botLabel(bot.name) : "An unknown bot";
    };
    const thread = {
      ...summary(data, await newMachineFor([data])),
      prompt: data.prompt,
      runsOn: data.runs_on,
      // Null for a thread that this page is still starting, and for one of OpenCode without an account.
      claude: data.claude as ClaudeOfThread | null,
      repository: data.repository,
      access: data.access,
      delivery: data.delivery,
      // For its next turn.
      agent: data.agent,
      // The one of OpenCode. Null is the one that it takes by itself.
      agentModel: data.agent_model,
      choice: choiceOf(data),
      used: data.models_used,
      state_version: data.state_version,
      latest_plan_sha256: data.latest_plan_sha256,
      failure: data.failure,
      losses: data.lost_machines.toSorted((a, b) => b.lost_at.localeCompare(a.lost_at)),
      pushed: data.delivered ?? data.undelivered,
      history: data.thread_history.map((entry) => ({ ...entry, by: nameOf(entry) })),
      sent: data.sent.map((item) => ({ ...item, by: nameOf(item) })),
    };
    return { mark: data.mark, pace: data.pace, thread, parts, artifacts: data.artifacts, cost: totalCost(data.machines) };
  },

  async planVersions(threadId: string) {
    // Only the page of a plan needs what reads plans, and every page loads this file.
    const { listPlanVersions } = await import("@/lib/plans/store");
    const versions = await listPlanVersions(await serverClient(), threadId);
    return versions.map((plan) => ({
      version: plan.version,
      sha256: plan.sha256,
      createdByName: creators[plan.created_by_kind] ?? (plan.created_by ? botLabel(plan.created_by.name) : "an unknown bot"),
      createdAt: plan.created_at,
    }));
  },
};

export type ThreadDetail = NonNullable<Awaited<ReturnType<typeof threads.get>>>["thread"];

async function named<Row>(table: "projects" | "clients", columns: string) {
  const { data, error } = await (await serverClient()).from(table).select(columns).order("name").returns<Row[]>();
  if (error) throw new Error(`Loading ${table} failed: ${error.code}`);
  return data;
}

export const directory = {
  projects: cache(() => named<Project>("projects", `id, name, repository, deliver_to_default, ${CHOICE}`)),
  bots: () => named<Named>("clients", "id, name"),
};
