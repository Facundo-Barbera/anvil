import "server-only";
import { row, rows } from "@anvil/server/database/client";
import { nothing, sql, type Sql } from "@anvil/server/database/sql";
import type { StoredChoice, StoredSetup } from "@anvil/protocol";
import { cache } from "react";
import { type StoredArtifact } from "@anvil/server/artifacts";
import { threadsMark } from "@/lib/look";
import { type Loss } from "@/lib/machines/losses";
import { totalCost, type CostRow } from "@anvil/server/machines/cost";
import { requireAccess } from "@/lib/session";
import type { Row as PartRow } from "@anvil/server/threads/parts";
import type { Pace } from "@anvil/server/threads/model-calls";
import { choiceOf } from "@anvil/server/threads/choice";
import { shortTitle } from "@anvil/server/threads/title";
import type { Actor, AccountOfThread, DeliveryOutput, HistoryEntry, ModelUse, Named, Place, SentMessage, Thread } from "@anvil/server/threads/types";
import { botLabel } from "@anvil/server/tokens/bot-name";

// A turn that still goes on has no `ms`: what it took so far is old when it arrives, so the page counts from the start.
type Turn = { version: number; startedAt: string; ms: number | null };

export type Project = Named & StoredChoice & { repository: string | null; deliver_to_default: boolean };

// Of one row of a thread, as t, with its project and bot as p and c.
const SUMMARY = sql`
  t.id, t.title, t.state, t.state_version, t.waiting_for, t.updated_at, t.client_id, t.project_id, t.latest_plan_version, t.approved_plan_version,
  t.outputs->'delivery' as delivered, t.outputs->'not_achieved' as not_achieved,
  case when p.id is not null then json_build_object('name', p.name, 'access_lost_at', p.access_lost_at) end as project,
  case when c.id is not null then json_build_object('name', c.name) end as client,
  waits_for_room(t) as waits_for_room, waits_for_claude(t) as waits_for_claude, t.failure->>'code' as failure_code, t.failure->'delivery' as undelivered,
  t.recipe_run_id, place(t) as place, unread(t) as unread, t.settled_at, t.settled_because, t.pinned_at, t.snoozed_until, t.used_at, t.stalled_since`;
const FROM = sql`threads t left join projects p on p.id = t.project_id left join clients c on c.id = t.client_id`;
// The rows that belong to a thread, as a list.
const listOf = (columns: Sql, from: Sql, order: Sql) => sql`(select coalesce(json_agg(x order by ${order}), '[]') from (select ${columns} from ${from}) x)`;
const NOTICES = listOf(sql`n.kind, n.state_version`, sql`notices n where n.thread_id = t.id`, sql`x.state_version`);
const DETAIL = sql`
  view_mark(t) as mark, thread_setup(t) as setup, thread_pace(t) as pace, claude(t) as claude, t.prompt, t.repository, t.access, t.delivery, t.model, t.effort, t.fast,
  models_used(t) as models_used, t.latest_plan_sha256, t.failure, t.workflow->>'runsOn' as runs_on, ${NOTICES} as notices,
  ${listOf(sql`m.id, m.message, m.attachments, m.actor_kind, m.actor_id, m.delivered_at, m.removing_at, m.removed_at, m.created_at, m.idempotency_key`, sql`thread_messages m where m.thread_id = t.id`, sql`x.created_at`)} as sent,
  ${listOf(sql`l.state_version, l.lost_at, l.step, l.step_kind, l.vitals, l.vitals_at, l.ec2_state, l.ec2_reason, l.host_check, l.system_check, l.console, l.journal, l.journal_ended_at, loss_cause(l) as cause`, sql`lost_machines l where l.thread_id = t.id`, sql`x.lost_at`)} as lost_machines,
  ${listOf(sql`m.seen_at, m.runs_on, m.hourly_usd, hours(m) as hours`, sql`machines m where m.thread_id = t.id`, sql`x.seen_at`)} as machines,
  ${listOf(sql`a.seq, a.id, a.name, a.type, a.size, a.sha256`, sql`artifacts a where a.thread_id = t.id`, sql`x.seq`)} as artifacts,
  ${listOf(sql`q.state_version, q.seq, q.part`, sql`thread_parts q where q.thread_id = t.id`, sql`x.state_version, x.seq`)} as parts,
  ${listOf(sql`h.state_version, h.action, h.created_at, h.detail->'never_ran' as never_ran, h.actor_kind, h.actor_id, h.detail`, sql`thread_history h where h.thread_id = t.id`, sql`x.state_version`)} as thread_history`;

const SILENT_AFTER = 2 * 60_000;

type Step = Pick<HistoryEntry, "state_version" | "action" | "created_at"> & { never_ran: true | null };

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
  not_achieved: unknown;
  project: { name: string; access_lost_at: string | null } | null;
  client: { name: string } | null;
  waits_for_room: { reason: string; since: string } | null;
  waits_for_claude: { name: string; until: string } | null;
  machines: { seen_at: string | null }[];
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
  stalled_since: string | null;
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
    | "agent"
    | "model"
    | "effort"
    | "fast"
    | "latest_plan_sha256"
    | "failure"
  > & { mark: string | null; setup: StoredSetup | null; pace: Pace | null; claude: AccountOfThread | null; models_used: ModelUse[]; runs_on: string | null; lost_machines: Loss[]; sent: Omit<SentMessage, "agent" | "model" | "effort" | "fast">[]; machines: (CostRow & Work["machines"][number])[]; artifacts: StoredArtifact[]; parts: PartRow[]; thread_history: (Step & Pick<HistoryEntry, "actor_kind" | "actor_id" | "detail">)[] };

function turnsOf(steps: Step[]): Turn[] {
  return steps.flatMap(({ action, never_ran, state_version, created_at }, index) => {
    if (action !== "start" || never_ran) return [];
    const end = steps[index + 1]?.created_at;
    return [{ version: state_version, startedAt: created_at, ms: end ? Math.max(0, Date.parse(end) - Date.parse(created_at)) : null }];
  });
}

const latest = (...times: (string | null)[]) => new Date(Math.max(...times.map((time) => Date.parse(time ?? "") || 0))).toISOString();

function summary(row: SummaryRow) {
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
    // It is done, and said that it did not do what it was asked.
    notAchieved: Boolean(row.not_achieved),
    notPushed: row.delivered?.status === "failed",
    // The files that kept the commits from the default branch.
    conflict: row.undelivered?.files ?? null,
    turns: turnsOf(row.thread_history),
    silentMs: silentMs > SILENT_AFTER ? silentMs : null,
    // Its last progress, if that was long ago.
    stalledSince: row.stalled_since,
    longTask: row.notices.some(
      ({ kind, state_version }) => kind === "long_task" && state_version === row.state_version,
    ),
  };
}

export type ThreadSummary = ReturnType<typeof summary>;

const creators: Partial<Record<Actor["kind"], string>> = { owner: "you", system: "the thread" };

// What is not settled comes first. Rehearsals are left out unless they are asked for. What belongs to a thread that works is asked
// only for those.
async function listThreads(ownerId: string, rehearsals: boolean) {
  const [all, working] = await Promise.all([
    rows<Omit<SummaryRow, keyof Work>>("Loading the threads", sql`
      select ${SUMMARY} from ${FROM} where t.owner_id = ${ownerId} ${rehearsals ? nothing : sql`and not t.is_rehearsal`}
      order by t.settled_at desc nulls first, t.updated_at desc`),
    // The last step says how long it has been running. A thread has all of them.
    rows<Work & { id: string }>("Loading the threads that work", sql`
      select t.id, ${listOf(sql`m.seen_at`, sql`machines m where m.thread_id = t.id`, sql`x.seen_at`)} as machines, ${NOTICES} as notices,
        ${listOf(sql`h.state_version, h.action, h.created_at, h.detail->'never_ran' as never_ran`, sql`thread_history h where h.thread_id = t.id order by h.state_version desc limit 1`, sql`x.state_version`)} as thread_history
      from threads t where t.owner_id = ${ownerId} and not hidden(t) and t.state in ('queued', 'running', 'waiting')`),
  ]);
  const workOf = new Map(working.map((row) => [row.id, row]));
  // What "hidden" says, which the database would look up for each thread again although its project is already here.
  const shown = all.filter(({ project }) => !project?.access_lost_at);
  return shown.map((row) => summary({ ...over, ...row, ...workOf.get(row.id) }));
}

type Listed = { mark: string; list: Promise<ThreadSummary[]> };
// The last list of each person. It is most of what the database sends, and its server has little memory, so it is only asked for
// again when its mark is another one.
const listed = new Map<string, Listed>();
const MOST_LISTS = 10;

export const threads = {
  // The mark has to be read before the list, see lib/look.ts.
  async list(ownerId: string, rehearsals = false): Promise<{ mark: string; list: ThreadSummary[] }> {
    const mark = await threadsMark(ownerId, rehearsals);
    const key = `${ownerId} ${rehearsals}`;
    let known = listed.get(key);
    if (known?.mark !== mark) {
      const asked: Listed = { mark, list: listThreads(ownerId, rehearsals) };
      asked.list.catch(() => listed.get(key) === asked && listed.delete(key));
      if (listed.size >= MOST_LISTS) listed.clear();
      listed.set(key, asked);
      known = asked;
    }
    return { mark, list: await known.list };
  },

  // All of a thread in one question. Every page that opens asks it for several threads.
  async get(ownerId: string, threadId: string) {
    const data = await row<DetailRow>("Loading the thread", sql`select ${SUMMARY}, ${DETAIL} from ${FROM} where t.id = ${threadId} and t.owner_id = ${ownerId} and not hidden(t)`);
    if (!data) return null;
    const byBots = [...data.thread_history, ...data.sent].some(({ actor_kind }) => actor_kind === "bot");
    const bots = byBots ? await directory.bots() : [];

    const nameOf = ({ actor_kind, actor_id }: Pick<HistoryEntry, "actor_kind" | "actor_id">) => {
      if (actor_kind === "system") return null;
      if (actor_kind === "owner") return "You";
      const bot = bots.find(({ id }) => id === actor_id);
      return bot ? botLabel(bot.name) : "An unknown bot";
    };
    const thread = {
      ...summary(data),
      prompt: data.prompt,
      setup: data.setup,
      runsOn: data.runs_on,
      // Null for a thread of OpenCode without an account, and for one that this page is still starting.
      claude: data.claude as AccountOfThread | null,
      repository: data.repository,
      access: data.access,
      delivery: data.delivery,
      // For its next turn.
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
    return { mark: data.mark, pace: data.pace, thread, parts: data.parts, artifacts: data.artifacts, cost: totalCost(data.machines) };
  },

  // Whoever asks has looked up the thread as theirs.
  async planVersions(threadId: string) {
    // Only the page of a plan needs what reads plans, and every page loads this file.
    const { listPlanVersions } = await import("@anvil/server/plans/store");
    const versions = await listPlanVersions(threadId);
    return versions.map((plan) => ({
      version: plan.version,
      sha256: plan.sha256,
      createdByName: creators[plan.created_by_kind] ?? (plan.created_by ? botLabel(plan.created_by.name) : "an unknown bot"),
      createdAt: plan.created_at,
    }));
  },
};

export type ThreadDetail = NonNullable<Awaited<ReturnType<typeof threads.get>>>["thread"];

// Of the person who is signed in, and of nobody else.
export const directory = {
  projects: cache(async () => {
    const { id } = await requireAccess("passkey");
    return rows<Project>("Loading the projects", sql`
      select id, name, repository, deliver_to_default, agent, model, effort, fast from projects where owner_id = ${id} and access_lost_at is null order by name`);
  }),
  async bots() {
    const { id } = await requireAccess("passkey");
    return rows<Named>("Loading the bots", sql`select id, name from clients where owner_id = ${id} order by name`);
  },
};
