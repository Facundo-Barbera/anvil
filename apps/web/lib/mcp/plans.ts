import "server-only";
import { hasWriteGrant } from "@/lib/github/write-grants";
import { withChanges, withDiagram } from "@/lib/plans/drawn";
import type { PlanChanges, PlanDraft } from "@/lib/plans";
import { createPlan, readPlan, submitPlan } from "@/lib/plans/store";
import { adminClient } from "@/lib/supabase/admin";
import type { BotIdentity } from "@/lib/tokens/authenticate";
import { ToolError } from "./errors";
import { needsEveryProject } from "./scope";
import { findProject, loadPlanned, submitted, translated } from "./threads";

type NewPlan = { project?: string; plan: PlanDraft; idempotencyKey?: string };

// Plans that a bot writes by itself, without a thread that works.
export const botPlans = {
  async create(bot: BotIdentity, { project: name, plan, idempotencyKey }: NewPlan) {
    if (!name) needsEveryProject(bot, "write a plan without a project");
    const project = name ? await findProject(bot, name) : null;
    const mayWrite = project !== null && (await hasWriteGrant(project.id, bot.id));
    const id = `thr_${crypto.randomUUID().replaceAll("-", "")}`;
    const made = await translated(createPlan({ id, ownerId: bot.ownerId, clientId: bot.id, project, mayWrite, idempotencyKey }, withDiagram(plan)));
    return { ...submitted(made), access: made.ok ? made.thread.access : ("none" as const) };
  },

  async update(bot: BotIdentity, threadId: string, version: number, changes: PlanChanges) {
    const thread = await loadPlanned(bot, threadId);
    const stale = new ToolError("stale_plan", "The plan has another version by now. Read the latest one with plan, and change that.", { currentState: thread.state });
    if (version !== thread.latest_plan_version) throw stale;
    const before = await readPlan(adminClient(), threadId, version);
    if (!before) throw stale;
    const saved = submitPlan(thread, withChanges(before.spec, changes), { kind: "bot", id: bot.id }, before.spec.identity.base_commit);
    return submitted(await translated(saved), thread.state);
  },
};
