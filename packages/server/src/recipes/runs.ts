import "server-only";
import { sql } from "../database/sql";
import type { StoredChoice } from "@anvil/protocol";
import type { InputProblem, Outputs, RecipeEvent, StoredRecord, WaitOptions } from "@anvil/recipes";
import { call as callDatabase, rows } from "../database/client";
import { refusalOf } from "../passing";
import type { ThreadState } from "../threads/types";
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
  // Its last progress, if that was long ago and nothing of it goes on.
  stalled_since: string | null;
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

const refusals: Record<string, string> = {
  not_found: "There is no such recipe or version for this project. It may have been deleted.",
  other_agent: "An account or a model belongs to one agent, and a thread that goes on keeps the one that it began with.",
  write_not_granted: "This needs write access to the project. The bot that started the run needs it, and so does the bot that saved this version of the recipe.",
  invalid_state: "The recipe run has already ended, or something it needs is in use.",
  idempotency_conflict: "This idempotency_key was already used for a different run.",
};

// Calls a function of the database, and says in words what it refuses.
export const call: typeof callDatabase = (name, args) =>
  callDatabase(name, args).catch((error) => {
    const { code, rule, detail } = refusalOf(error);
    if (code === "P0001" && rule === "version_conflict") {
      throw new RecipeError("version_conflict", `The latest version is ${detail}, and this save did not start from it. Read that one, put your change into it, and save again from version ${detail}.`);
    }
    if (code === "P0001" && refusals[rule]) throw new RecipeError(rule as RecipeError["code"], refusals[rule]);
    throw error;
  }) as ReturnType<typeof callDatabase<never>>;

export const activeRecipes = (projectIds: string[]) =>
  rows<{ project_id: string; recipe: string; inputs: Outputs }>("Loading the active recipes", sql`
    select project_id, recipe, inputs from recipe_activations where project_id = any(${projectIds}) order by recipe`);

export const recordsOf = (runIds: string[]) =>
  rows<RecipeRecord>("Loading the records of a run", sql`select * from recipe_records where run_id = any(${runIds}) order by created_at`);

export async function joinedRecords(runIds: string[]) {
  if (!runIds.length) return [];
  return rows<JoinedRecord>("Loading the records of the runs", sql`
    select r.*, case when t.id is not null then
      json_build_object('state', t.state, 'waiting_for', t.waiting_for, 'agent', t.agent, 'model', t.model, 'effort', t.effort, 'fast', t.fast, 'stalled_since', t.stalled_since) end as thread
    from recipe_records r left join threads t on t.id = r.thread_id where r.run_id = any(${runIds}) order by r.created_at`);
}

// For a list: what its steps were asked and what they gave back can be as long as a plan, so it has only the questions that
// wait for an answer.
export async function listedRecordsOf(runIds: string[]) {
  type Listed = Omit<RecipeRecord, "result"> & { answered_by: string | null };
  const listed = await rows<Listed>("Listing the records of runs", sql`
    select run_id, job, name, kind, state, thread_id, error, stuck, created_at, settled_at, result->>'answered_by' as answered_by,
      case when kind = 'wait' and state = 'pending' then options else '{}' end as options
    from recipe_records where run_id = any(${runIds}) order by created_at`);
  return listed.map(({ answered_by, ...record }) => ({ ...record, result: answered_by ? { answered_by } : null }) as RecipeRecord);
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
