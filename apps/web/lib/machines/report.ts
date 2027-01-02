import { z } from "zod";
import { row } from "@anvil/server/database/client";
import { sql } from "@anvil/server/database/sql";
import { addressHourlyUsd, agents, computeTypes, diskGiBMonthUsd, fileGiBMonthUsd, type Vitals } from "@anvil/protocol";
import { environmentCost, modelPrices, serverCost, type ServerHours } from "@anvil/server/machines/cost";
import type { Loss } from "./losses";

const listed = ["starting", "running", "stopping", "stopped"];
const states = {
  all: [...listed, "destroyed"],
  listed,
  on: ["starting", "running"],
  starting: ["starting"],
  running: ["running"],
  stopping: ["stopping"],
  stopped: ["stopped"],
  removed: ["destroyed"],
};

// What the address of a request asks for. Without anything it starts with the machines that are on. by is mine, checks, all, you or the id of a bot.
export const machineView = z.object({
  month: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/).optional(),
  by: z.string().max(40).default("mine"),
  // The id of an account, or the agent of the work that had none.
  account: z.union([z.literal("all"), z.enum(agents), z.uuid()]).default("all"),
  state: z.enum(Object.keys(states) as (keyof typeof states)[]).default("all"),
  search: z.string().trim().max(100).default(""),
  sort: z.enum(["name", "by", "type", "state", "memory", "disk", "load", "started", "stopped", "hours", "cost"]).default("state"),
  order: z.enum(["up", "down"]).default("up"),
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().pipe(z.union([z.literal(25), z.literal(50), z.literal(100)])).default(100),
});
export type MachineView = Required<z.output<typeof machineView>>;

type Costs = { on_hours: number; time_usd: number; address_usd: number; disk_usd: number };

export type Machine = Costs & {
  id: string;
  thread_id: string;
  title: string;
  asked_by: string;
  // The name of the one it used last.
  claude_account: string;
  runs_on: string;
  state: "starting" | "running" | "stopping" | "stopped" | "destroyed";
  thread_state: string;
  started_at: string;
  stopped_at: string | null;
  last_answer_at: string | null;
  vitals: Partial<Vitals> | null;
  vitals_at: string | null;
  disk_hours: number;
  desktop: { open: boolean } | null;
  can_delete: boolean;
  last_loss: Loss | null;
};

export type Use = Costs & { grp: "mine" | "checks"; removed: boolean; machines: number; disk_hours: number };

// A machine counts for the account it used last, and a call for the account whose token made it.
type AccountUse = {
  id: string;
  name: string;
  machines: number;
  on_hours: number;
  usd: number;
  calls: number;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  // What its calls would cost at the API. It is an estimate, except for what OpenCode says itself.
  model_usd: number;
};

// The calls of one model for one account, in tests or in real work. Null dollars are for a model whose price anvil does not know.
type ModelTotals = {
  grp: Use["grp"];
  account: string;
  account_name: string;
  model: string;
  fast: boolean;
  calls: number;
  // Calls from before anvil stored what goes to the cache, so their cost is too low.
  less_exact: number;
  input_tokens: number;
  cached_tokens: number;
  output_tokens: number;
  cache_write_tokens: number;
  cache_write_1h_tokens: number;
  usd: number | null;
};

type Report = {
  machines: Machine[];
  page: number;
  total: Costs & { machines: number };
  askers: { value: string; name: string }[];
  uses: Use[];
  claude: AccountUse[];
  models: ModelTotals[];
  files: { bytes: number; usd: number };
  notices: {
    id: number;
    kind: "long_task" | "start_failed" | "save_failed";
    created_at: string;
    thread_id: string;
    title: string;
  }[];
  since: string | null;
};

const prices = {
  address: addressHourlyUsd,
  disk: diskGiBMonthUsd,
  files: fileGiBMonthUsd,
  models: modelPrices,
  types: Object.fromEntries(Object.entries(computeTypes).map(([name, { hourlyUsd, diskGiB }]) => [name, { hour: hourlyUsd, disk: diskGiB }])),
};

const startOf = (month: string, later = 0) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + later, 1));

type Answer = Report & { environments: { builds: number; hours: number }; servers: ServerHours };

// The machines of a month, one page of them, and what the month cost. All of it is one question to the database.
export async function machineReport(ownerId: string, asked: z.output<typeof machineView>) {
  const at = Date.now();
  const month = asked.month ?? new Date(at).toISOString().slice(0, 7);
  const [first, last] = [startOf(month), startOf(month, 1)];
  const [from, to] = [first.toISOString(), last.toISOString()];
  const { state, order, by, account, search, sort, page, size } = asked;
  const view = { by, account, search, sort, page, size, states: states[state], down: order === "down" };
  const { answer } = (await row<{ answer: Answer }>("Loading the machines", sql`
    select machines_of_month(p_owner => ${ownerId}, p_from => ${from}, p_to => ${to}, p_prices => ${JSON.stringify(prices)}, p_view => ${JSON.stringify(view)})
      || jsonb_build_object(
        'environments', (select to_jsonb(e) from environment_hours(${ownerId}, ${from}, ${to}) e),
        'servers', (select to_jsonb(s) from dev_server_hours(${ownerId}, ${from}, ${to}) s)) as answer`))!;
  const elapsed = Math.min(1, (at - first.getTime()) / (last.getTime() - first.getTime()));
  const environments = { ...answer.environments, usd: environmentCost(answer.environments.hours) };
  return { ...answer, environments, servers: { ...answer.servers, usd: serverCost(answer.servers) }, month, at, elapsed };
}

export type Snapshot = Awaited<ReturnType<typeof machineReport>>;
