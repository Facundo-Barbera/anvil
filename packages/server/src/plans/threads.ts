import "server-only";
import { row, rows } from "../database/client";
import { sql } from "../database/sql";
import type { Actor, Place, Thread } from "../threads/types";
import { botLabel } from "../tokens/bot-name";
import type { PlanSpec } from "./index";
import type { PlanComment } from "./outline";

export type PlannedThread = Pick<Thread, "id" | "title" | "state" | "state_version" | "waiting_for" | "recipe_run_id" | "access" | "model" | "effort" | "fast" | "claude"> & {
  // plan as long as no thread worked on it.
  place: Place;
  latest_plan_version: number;
  approved_plan_version: number | null;
  client: { name: string } | null;
  project: { id: string; name: string; repository: string | null; deliver_to_default: boolean } | null;
  // Null for one that a check wrote straight into the database, without what every plan has.
  plan: { type: PlanSpec["plan_type"] | null };
};

export const readPlannedThread = (ownerId: string, threadId: string) =>
  row<PlannedThread>("Loading the plan", sql`
    select t.id, t.title, t.state, t.state_version, t.waiting_for, t.recipe_run_id, t.access, place(t) as place, t.agent, t.model, t.effort, t.fast,
      t.latest_plan_version, t.approved_plan_version, claude(t) as claude,
      case when c.id is not null then json_build_object('name', c.name) end as client,
      case when p.id is not null then json_build_object('id', p.id, 'name', p.name, 'repository', p.repository, 'deliver_to_default', p.deliver_to_default) end as project,
      json_build_object('type', l.spec->>'plan_type') as plan
    from threads t
    left join clients c on c.id = t.client_id
    left join projects p on p.id = t.project_id
    left join plans l on l.thread_id = t.id and l.version = t.latest_plan_version
    where t.id = ${threadId} and t.owner_id = ${ownerId} and not hidden(t) and t.latest_plan_version is not null`);

// What the thread answered at the end of its last turn.
export async function readResponse(threadId: string) {
  return (await row<Pick<Thread, "response">>("Loading the result", sql`select response from threads where id = ${threadId}`))!.response;
}

export type Approval = { state_version: number; note: string | null; handed_over: boolean | null; answers: PlanComment[] | null };

// The last approval: what the owner wrote with it, the answers that differ from the plan, and whether a flow does the work and not the thread.
export const readApproval = (threadId: string) =>
  row<Approval>("Loading the approval", sql`
    select state_version, detail->>'note' as note, detail->'handed_over' as handed_over, detail->'comments' as answers
    from thread_history where thread_id = ${threadId} and action = 'approve' order by state_version desc limit 1`);

export type PlanDecision = {
  version: number;
  action: "approve" | "request_changes";
  actor_kind: Actor["kind"];
  created_at: string;
  note: string | null;
  comments: PlanComment[] | null;
  handed_over: boolean | null;
};

// Every decision on the versions of a plan, the newest first. A bot that decided is the one that launched the thread.
export const listDecisions = (threadId: string) =>
  rows<PlanDecision>("Loading the decisions", sql`
    select detail->'plan_version' as version, action, actor_kind, created_at, detail->>'note' as note, detail->'comments' as comments, detail->'handed_over' as handed_over
    from thread_history where thread_id = ${threadId} and action in ('approve', 'request_changes') order by state_version desc`);

type ChangeRequest = { actor_kind: Actor["kind"]; comments: PlanComment[] };

// A comment that sent a version back, whether it was written here or came over MCP.
export type Remark = PlanComment & { by: string; version: number };

export async function readRemarks({ id: threadId, client }: Pick<PlannedThread, "id" | "client">, version: number): Promise<Remark[]> {
  const asked = await row<ChangeRequest>("Loading the earlier comments", sql`
    select actor_kind, detail->'comments' as comments from thread_history
    where thread_id = ${threadId} and action = 'request_changes' and detail->>'plan_version' = ${String(version)} order by state_version desc limit 1`);
  if (!asked) return [];
  const by = asked.actor_kind !== "bot" ? "You" : client ? botLabel(client.name) : "A bot";
  return asked.comments.map((comment) => ({ ...comment, by, version }));
}
