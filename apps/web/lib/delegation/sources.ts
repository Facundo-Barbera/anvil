import "server-only";
import type { Directory, Named, ThreadDetail, ThreadSource, ThreadSummary } from "@/lib/contracts/pr7";
import { listPlanVersions, readPlan } from "@/lib/plans/store";
import { adminClient } from "@/lib/supabase/admin";
import { serverClient } from "@/lib/supabase/server";
import type { Actor, Thread } from "@/lib/threads/types";

const SUMMARY =
  "id, title, state, waiting_for, updated_at, client_id, project:projects(name), client:clients(name)";

type SummaryRow = Pick<
  Thread,
  "id" | "title" | "state" | "waiting_for" | "updated_at" | "client_id"
> & { project: { name: string } | null; client: { name: string } | null };

type DetailRow = SummaryRow & Pick<Thread, "prompt" | "question" | "response" | "failure">;

function summary(row: SummaryRow): ThreadSummary {
  return {
    id: row.id,
    title: row.title,
    state: row.state,
    waitingFor: row.waiting_for,
    projectName: row.project?.name ?? null,
    createdByName: row.client_id === null ? "you" : (row.client?.name ?? "an unknown bot"),
    updatedAt: row.updated_at,
  };
}

const creators: Partial<Record<Actor["kind"], string>> = { owner: "you", system: "the thread" };

export const threads: ThreadSource = {
  async list() {
    const { data, error } = await adminClient()
      .from("threads")
      .select(SUMMARY)
      .order("updated_at", { ascending: false })
      .returns<SummaryRow[]>();
    if (error) throw new Error(`Threads could not be loaded: ${error.code}`);
    return data.map(summary);
  },

  async get(threadId): Promise<ThreadDetail | null> {
    const { data, error } = await adminClient()
      .from("threads")
      .select(`${SUMMARY}, prompt, question, response, failure`)
      .eq("id", threadId)
      .maybeSingle<DetailRow>();
    if (error) throw new Error(`The thread could not be loaded: ${error.code}`);
    return (
      data && {
        ...summary(data),
        prompt: data.prompt,
        question: data.question,
        response: data.response,
        failure: data.failure?.message ?? null,
      }
    );
  },

  async plan(threadId, version) {
    const plan = await readPlan(await serverClient(), threadId, version);
    return (
      plan && {
        version: plan.version,
        sha256: plan.sha256,
        html: plan.html,
        sections: plan.sections,
      }
    );
  },

  async planVersions(threadId) {
    const versions = await listPlanVersions(await serverClient(), threadId);
    return versions.map((plan) => ({
      version: plan.version,
      sha256: plan.sha256,
      createdByName: creators[plan.created_by_kind] ?? plan.created_by?.name ?? "an unknown bot",
      createdAt: plan.created_at,
    }));
  },
};

async function named(table: "projects" | "clients"): Promise<Named[]> {
  const { data, error } = await (await serverClient()).from(table).select("id, name").order("name");
  if (error) throw new Error(`Loading ${table} failed: ${error.code}`);
  return data;
}

export const directory: Directory = {
  projects: () => named("projects"),
  bots: () => named("clients"),
};
