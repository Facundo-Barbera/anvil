import "server-only";
import type { StoredChoice } from "@anvil/protocol";
import type { InputProblem, Outputs, RecipeEvent, StoredRecord, WaitOptions } from "@anvil/recipes";
import { adminClient } from "../supabase/admin";
import type { ThreadState } from "../threads/types";
import { CHOICE } from "../threads/choice";
import type { JoinedRecord } from "./steps";

export class RecipeError extends Error {
  constructor(
    readonly code: "not_found" | "invalid_input" | "invalid_state" | "idempotency_conflict" | "stale_plan" | "owner_decides" | "version_conflict" | "write_not_granted" | "other_agent",
    message: string,
    // The step it happened at, as job/name.
    readonly step: string | null = null,
    readonly problems: InputProblem[] = [],
  ) {
    super(message);
  }
}

// Its model is for every step that names none. Without one it is that of the project.
export type RecipeRun = StoredChoice & {
  id: string;
  owner_id: string;
  // The bot that started it, or null when its owner did.
  client_id: string | null;
  project_id: string;
  recipe: string;
  // The exact version it runs, whatever happens to the recipe. Null only without a stored one.
  recipe_id: string | null;
  version: number;
  inputs: Outputs;
  // What it was asked, in the words of the recipe.
  asked: string | null;
  event: RecipeEvent | null;
  // Null is the one of the project.
  claude_account_id: string | null;
  state: ThreadState;
  state_version: number;
  outputs: Record<string, Outputs>;
  failure: string | null;
  failed_step: string | null;
  // Why the last try to go on did not end, and when. It is no failure of the run, which is tried again.
  advance_error: string | null;
  advance_failed_at: string | null;
  // How often one of its steps was started again after it failed.
  relaunches: number;
  // Whether its bot wants to be woken when it finishes.
  follow: boolean;
  created_at: string;
  updated_at: string;
};

type ShownWait = WaitOptions & { shown_sha256?: string };

export type RecipeRecord = StoredRecord & {
  run_id: string;
  kind: "thread" | "step" | "wait";
  thread_id: string | null;
  options: ShownWait;
  // Why a wait for GitHub cannot end as GitHub is now, in words. Null while it can.
  stuck: string | null;
  created_at: string;
  settled_at: string | null;
};

type Rule = { code: string; message: string; details: string | null };

const refusals: Record<string, string> = {
  not_found: "There is no such recipe or version for this project. It may have been deleted.",
  other_agent: "An account or a model belongs to one agent, and a thread that goes on keeps the one that it began with.",
  write_not_granted: "This needs write access to the project. The bot that started the run needs it, and so does the bot that saved this version of the recipe.",
  invalid_state: "The recipe run has already ended, or something it needs is in use.",
  idempotency_conflict: "This idempotency_key was already used for a different run.",
};

export async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await adminClient().rpc(name, args);
  if (!error) return data as T;
  const { code, message, details } = error as Rule;
  if (code === "P0001" && message === "version_conflict") {
    throw new RecipeError("version_conflict", `The latest version is ${details}, and this save did not start from it. Read that one, put your change into it, and save again from version ${details}.`);
  }
  if (code === "P0001" && refusals[message]) throw new RecipeError(message as RecipeError["code"], refusals[message]);
  throw new Error(`${name} failed: ${code} ${message}`);
}

export async function activeRecipes(projectIds: string[]) {
  const { data, error } = await adminClient()
    .from("recipe_activations")
    .select("project_id, recipe, inputs")
    .in("project_id", projectIds)
    .order("recipe")
    .returns<{ project_id: string; recipe: string; inputs: Outputs }[]>();
  if (error) throw new Error(`Loading the active recipes failed: ${error.code}`);
  return data;
}

export async function recordsOf(runIds: string[]) {
  const { data, error } = await adminClient()
    .from("recipe_records")
    .select("*")
    .in("run_id", runIds)
    .order("created_at")
    .returns<RecipeRecord[]>();
  if (error) throw new Error(`Loading the records of a run failed: ${error.code}`);
  return data;
}

export async function joinedRecords(runIds: string[]) {
  if (!runIds.length) return [];
  const { data, error } = await adminClient()
    .from("recipe_records")
    .select(`*, thread:threads(state, waiting_for, ${CHOICE})`)
    .in("run_id", runIds)
    .order("created_at")
    .returns<JoinedRecord[]>();
  if (error) throw new Error(`Loading the records of the runs failed: ${error.code}`);
  return data;
}

// For a list: what its steps were asked and what they gave back can be as long as a plan, so it has only the questions that
// wait for an answer.
export async function listedRecordsOf(runIds: string[]) {
  const records = () => adminClient().from("recipe_records");
  const [all, asked] = await Promise.all([
    records()
      .select("run_id, job, name, kind, state, thread_id, error, stuck, created_at, settled_at, answered_by:result->>answered_by")
      .in("run_id", runIds)
      .order("created_at")
      .returns<(Omit<RecipeRecord, "options" | "result"> & { answered_by: string | null })[]>(),
    records().select("run_id, job, name, options").in("run_id", runIds).eq("kind", "wait").eq("state", "pending")
      .returns<Pick<RecipeRecord, "run_id" | "job" | "name" | "options">[]>(),
  ]);
  const error = all.error ?? asked.error;
  if (error) throw new Error(`Listing the records of runs failed: ${error.code}`);
  const keyOf = (record: Pick<RecipeRecord, "run_id" | "job" | "name">) => `${record.run_id} ${stepId(record)}`;
  const optionsOf = new Map(asked.data!.map((record) => [keyOf(record), record.options]));
  return all.data!.map(({ answered_by, ...record }) => ({ ...record, options: optionsOf.get(keyOf(record)) ?? {}, result: answered_by ? { answered_by } : null }) as RecipeRecord);
}

export const stepId = ({ job, name }: Pick<RecipeRecord, "job" | "name">) => `${job}/${name}`;

type Answer = { runId: string; wait: string; outputs: Outputs; shown?: string; clientId: string | null };

// The one way to answer a wait, for a bot over MCP and for a person on the screen. Whoever calls it has looked up the
// run as theirs.
export async function answerWait({ runId, wait, outputs, shown, clientId }: Answer) {
  const record = (await recordsOf([runId])).find((item) => stepId(item) === wait && item.kind === "wait");
  if (!record || !("ask" in record.options)) throw new RecipeError("not_found", `This run asks nothing named ${wait}.`);
  if (clientId && record.options.for === "owner") {
    throw new RecipeError("owner_decides", `Only the owner can answer ${wait}, because the recipe asks for it. Leave it to them: they answer it at review_url.`);
  }
  const { choices, note_for, shown_sha256 } = record.options;
  const choice = String(outputs.choice);
  if (!choices.includes(choice)) throw new RecipeError("invalid_input", `outputs.choice must be one of: ${choices.join(", ")}.`);
  if (note_for?.includes(choice) && !String(outputs.note ?? "").trim()) {
    throw new RecipeError("invalid_input", `The choice ${choice} needs outputs.note, which says what to change.`);
  }
  if (shown_sha256 && shown !== shown_sha256) {
    throw new RecipeError("stale_plan", "shown_sha256 is not the one of the files this wait shows. Read them again with status and artifacts.");
  }
  const answered = await call<boolean>("answer_recipe_wait", {
    p_run_id: runId,
    p_job: record.job,
    p_name: record.name,
    p_result: { outputs, artifacts: [], answered_by: clientId ? `bot ${clientId}` : "owner" },
    p_client_id: clientId,
  });
  if (!answered) throw new RecipeError("invalid_state", "This wait already has an answer.");
}
