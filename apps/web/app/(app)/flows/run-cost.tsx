import { DataTable } from "@anvil/ui/data-table";
import type { RunView } from "@/lib/recipes/view";
import { splitCents } from "../machines/cents";
import { modelUsd, tokens, usd } from "../threads/format";

const hours = (count: number) => `${count.toLocaleString("en-GB", { maximumFractionDigits: 2 })} h`;

// The cents of the rounds add up to those of the total.
export function RunCost({ cost: { total, rounds } }: { cost: NonNullable<RunView["cost"]> }) {
  const model = splitCents(rounds.map((round) => round.model_usd));
  const machines = splitCents(rounds.map((round) => round.machine_usd));
  // Less than a cent still says that it was something.
  const shown = (cents: number, exact: number) => cents || Math.min(exact, 0.001);
  return (
    <section className="grid gap-3">
      <h2>What each round cost</h2>
      <DataTable
        label="What each round of this run cost"
        stacked
        rows={rounds.map((round, index) => ({ ...round, modelCents: model[index]!, machineCents: machines[index]! }))}
        rowKey={({ round }) => String(round)}
        columns={[
          { header: "Round", onSmall: "title", cell: ({ round }) => <span className="font-medium">{round === null ? "Before a step started again" : `Round ${round}`}</span>, total: "Total" },
          { header: "Tokens read", numeric: true, cell: (row) => tokens(row.input_tokens), total: tokens(total.input_tokens) },
          { header: "Written to cache", numeric: true, cell: (row) => tokens(row.cache_write_tokens), total: tokens(total.cache_write_tokens) },
          { header: "Tokens written", numeric: true, cell: (row) => tokens(row.output_tokens), total: tokens(total.output_tokens) },
          { header: "Model", numeric: true, cell: (row) => modelUsd(shown(row.modelCents, row.model_usd), row.less_exact), total: modelUsd(total.model_usd, total.less_exact) },
          { header: "Machine time", numeric: true, cell: (row) => hours(row.machine_hours), total: hours(total.machine_hours) },
          { header: "Machines", numeric: true, cell: (row) => usd(shown(row.machineCents, row.machine_usd)), total: usd(total.machine_usd) },
        ]}
      />
      <p className="max-w-[72ch] text-sm text-muted-foreground">
        Estimated. The model is at the prices of the API, and for OpenCode what it says itself. The plan of each account pays for it.
        Machines have their address and disk, at the prices of AWS. A step that is not part of a loop counts in round 1.
      </p>
    </section>
  );
}
