import { Button } from "@anvil/ui/components/ui/button";
import { DataTable } from "@anvil/ui/data-table";
import { usd } from "../threads/format";
import type { Filter, Snapshot } from "./types";

// Machines cost money at AWS, and calls count against the limit of the account that made them.
export function ByAccount({ snapshot: { claude, uses }, onShow }: { snapshot: Snapshot; onShow: (filter: Filter) => void }) {
  if (!claude.length) return null;
  const by = uses.some(({ grp }) => grp !== "mine") ? "all" : "mine";
  const total = (of: (row: Snapshot["claude"][number]) => number) => claude.reduce((sum, row) => sum + of(row), 0);
  return (
    <section className="grid gap-3">
      <h2>By account</h2>
      <DataTable
        label="What each account used this month"
        stacked
        rows={claude}
        rowKey={({ id }) => id}
        columns={[
          { header: "Account", onSmall: "title", cell: ({ name }) => <span className="font-medium">{name}</span>, total: "Total" },
          { header: "Machines", numeric: true, cell: ({ machines }) => machines, total: total(({ machines }) => machines) },
          { header: "Hours", numeric: true, cell: ({ on_hours }) => on_hours.toFixed(2), total: total(({ on_hours }) => on_hours).toFixed(2) },
          { header: "Machine cost", numeric: true, cell: (row) => usd(row.usd), total: usd(total((row) => row.usd)) },
          { header: "Model calls", numeric: true, cell: ({ calls }) => calls.toLocaleString("en-GB"), total: total(({ calls }) => calls).toLocaleString("en-GB") },
          { header: "Model cost", numeric: true, cell: (row) => usd(row.model_usd), total: usd(total((row) => row.model_usd)) },
          {
            header: "Table",
            cell: ({ id, name }) => (
              <Button variant="secondary" aria-label={`Show in the table: machines of ${name}`} onClick={() => onShow({ by, account: id })}>
                Show
              </Button>
            ),
          },
        ]}
      />
      <p className="max-w-[72ch] text-sm text-muted-foreground">
        A machine counts for the account it used last, and each call for the account that made it. Machine cost is the estimate for AWS, without files
        {by === "all" && ", with tests"}. Model cost is an estimate at the prices of the API, or what OpenCode says, not a bill.
      </p>
    </section>
  );
}
