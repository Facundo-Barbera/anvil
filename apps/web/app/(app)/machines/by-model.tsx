import { DataTable } from "@anvil/ui/data-table";
import { modelUsd, nameOfModel, tokens } from "../threads/format";
import type { Snapshot } from "./types";

type Row = Snapshot["models"][number];

// A call from before anvil stored what goes to the cache costs more than it says.
const costOf = ({ usd: cost, less_exact: old }: Pick<Row, "less_exact"> & { usd: number | null }) =>
  cost === null ? "No price known" : modelUsd(cost, old);

const groups = { mine: "Your use, without tests", checks: "Checks of anvil" };

export function ByModel({ snapshot: { models } }: { snapshot: Snapshot }) {
  if (!models.length) return null;
  const total = (of: (row: Row) => number, rows = models) => rows.reduce((sum, row) => sum + of(row), 0);
  const costIn = (rows: Row[]) => costOf({ usd: total((row) => row.usd ?? 0, rows), less_exact: total((row) => row.less_exact, rows) });
  const hasTests = models.some(({ grp }) => grp === "checks");
  const old = total((row) => row.less_exact);
  return (
    <section className="grid gap-3">
      <h2>By model</h2>
      <DataTable
        label="What each model used this month, by account"
        stacked
        rows={models}
        rowKey={({ grp, account, model, fast }) => `${grp} ${account} ${model} ${fast}`}
        groupOf={hasTests ? ({ grp }) => ({ key: grp, label: `${groups[grp]}: ${costIn(models.filter((row) => row.grp === grp))}` }) : undefined}
        columns={[
          { header: "Model", onSmall: "title", cell: ({ model, fast }) => <span className="font-medium">{nameOfModel(model)}{fast && ", fast"}</span>, total: "Total" },
          { header: "Account", cell: ({ account_name }) => account_name },
          { header: "Calls", numeric: true, cell: ({ calls }) => calls.toLocaleString("en-GB"), total: total(({ calls }) => calls).toLocaleString("en-GB") },
          { header: "Tokens read", numeric: true, cell: (row) => tokens(row.input_tokens), total: tokens(total((row) => row.input_tokens)) },
          { header: "Written to cache", numeric: true, cell: (row) => tokens(row.cache_write_tokens), total: tokens(total((row) => row.cache_write_tokens)) },
          { header: "Tokens written", numeric: true, cell: (row) => tokens(row.output_tokens), total: tokens(total((row) => row.output_tokens)) },
          { header: "Estimated cost", numeric: true, cell: costOf, total: costIn(models) },
        ]}
      />
      <p className="max-w-[72ch] text-sm text-muted-foreground">
        Estimated at the prices of the API, and for OpenCode what it says itself. It is not a bill: the plan of each account pays for its calls, and usage credits pay for fast mode.
        {old > 0 && ` “At least” marks ${old.toLocaleString("en-GB")} older calls that are less exact, because anvil did not store yet what they wrote to the cache.`}
      </p>
    </section>
  );
}
