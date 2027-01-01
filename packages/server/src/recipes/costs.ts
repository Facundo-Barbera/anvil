import "server-only";
import { modelPrices, totalCost, type CostRow } from "../machines/cost";
import { call } from "./runs";
import type { Step } from "./steps";

// What the model would cost at the API and what the machines cost at list price. Both are estimates.
export type Spent = {
  calls: number;
  // Calls whose cost is too low, because anvil does not know what they wrote to the cache or the price of their model.
  less_exact: number;
  input_tokens: number;
  cached_tokens: number;
  cache_write_tokens: number;
  output_tokens: number;
  model_usd: number;
  machine_hours: number;
  machine_usd: number;
};

// What a step used that was started again later has no round any more.
export type RoundCost = Spent & { round: number | null };

type Row = Omit<Spent, "machine_hours" | "machine_usd"> & { record: string | null; machines: CostRow[] };

function add(all: Spent[]): Spent {
  const sum = (key: keyof Spent) => all.reduce((total, one) => total + one[key], 0);
  return {
    calls: sum("calls"), less_exact: sum("less_exact"),
    input_tokens: sum("input_tokens"), cached_tokens: sum("cached_tokens"),
    cache_write_tokens: sum("cache_write_tokens"), output_tokens: sum("output_tokens"),
    model_usd: sum("model_usd"), machine_hours: sum("machine_hours"), machine_usd: sum("machine_usd"),
  };
}

// The cost of a run, of each of its rounds and of each step. A step outside of a loop runs once, so it is in round 1.
export async function costsOf(runId: string, steps: Step[]) {
  const rows = await call<Row[]>("run_costs", { p_run_id: runId, p_models: modelPrices });
  const spent = rows.map(({ machines, record, ...model }) => ({
    record,
    ...model,
    machine_hours: machines.reduce((total, { hours }) => total + hours.on, 0),
    machine_usd: totalCost(machines),
  }));
  const roundOf = new Map(steps.flatMap(({ rounds = [] }) => rounds.map(({ record, round }) => [record, round] as const)));
  const byRound = Map.groupBy(spent, ({ record }) => (record === null ? null : (roundOf.get(record) ?? 1)));
  const rounds = [...byRound]
    .map(([round, all]): RoundCost => ({ round, ...add(all) }))
    .toSorted((a, b) => (a.round ?? 0) - (b.round ?? 0));
  const ofStep = ({ id, rounds }: Step) => {
    const records = new Set(rounds?.map(({ record }) => record) ?? [id]);
    const own = spent.filter(({ record }) => record !== null && records.has(record));
    return own.length ? add(own) : null;
  };
  return { total: add(spent), rounds, ofStep };
}
