import "server-only";
import { z } from "zod";
import { addressHourlyUsd, computeTypes, diskGiBMonthUsd, fileGiBMonthUsd, models, type Vitals } from "@anvil/protocol";
import { e2e } from "@/lib/access";
import type { Owner } from "@/lib/session";
import { adminClient } from "@/lib/supabase/admin";
import { environmentCost, serverCost, type ServerHours } from "./cost";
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

// What the address of a request asks for. Without anything it starts with the machines that are on. by is mine, checks, e2e, all, you or the id of a bot.
export const machineView = z.object({
  month: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/).optional(),
  by: z.string().max(40).default("mine"),
  // The id of a Claude account.
  account: z.union([z.literal("all"), z.uuid()]).default("all"),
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
  // False for a machine of the test account, whose thread only that account can open.
  own: boolean;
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

export type Use = Costs & { grp: "mine" | "checks" | "e2e"; removed: boolean; machines: number; disk_hours: number };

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
  // What its calls would cost at the API. This and the rest of the money for Claude is an estimate.
  model_usd: number;
};

// The calls of one model for one account. Null dollars are for a model whose price anvil does not know.
type ModelTotals = {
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
  models: Object.fromEntries(Object.values(models).map(({ id, price, fast }) => [id, { standard: price, fast }])),
  types: Object.fromEntries(Object.entries(computeTypes).map(([name, { hourlyUsd, diskGiB }]) => [name, { hour: hourlyUsd, disk: diskGiB }])),
};

const startOf = (month: string, later = 0) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + later, 1));

// The machines of a month, one page of them, and what the month cost. All of it is one question to the database.
export async function machineReport({ id, email }: Owner, asked: z.output<typeof machineView>) {
  const at = Date.now();
  const month = asked.month ?? new Date(at).toISOString().slice(0, 7);
  const [from, to] = [startOf(month), startOf(month, 1)];
  const { state, order, by, account, search, sort, page, size } = asked;
  const span = { p_owner: id, p_tests: email !== e2e.email, p_from: from.toISOString(), p_to: to.toISOString() };
  // As reads, so that they are asked again when the connection broke.
  const building = adminClient().rpc("environment_hours", span, { get: true }).single<{ builds: number; hours: number }>();
  const serving = adminClient().rpc("dev_server_hours", span, { get: true }).single<ServerHours>();
  const reading = adminClient().rpc(
    "machines_of_month",
    {
      ...span,
      p_prices: JSON.stringify(prices),
      p_view: JSON.stringify({ by, account, search, sort, page, size, states: states[state], down: order === "down" }),
    },
    { get: true },
  );
  const [{ data, error }, built, served] = await Promise.all([reading, building, serving]);
  if (error) throw new Error(`Machines could not be loaded: ${error.code}`);
  if (built.error) throw new Error(`The images of environments could not be loaded: ${built.error.code}`);
  if (served.error) throw new Error(`The dev servers could not be loaded: ${served.error.code}`);
  const elapsed = Math.min(1, (at - from.getTime()) / (to.getTime() - from.getTime()));
  const environments = { ...built.data, usd: environmentCost(built.data.hours) };
  return { ...(data as Report), environments, servers: { ...served.data, usd: serverCost(served.data) }, month, at, elapsed };
}

export type Snapshot = Awaited<ReturnType<typeof machineReport>>;
