import { monthlyBudgetUsd } from "@anvil/protocol";
import { DataTable } from "@anvil/ui/data-table";
import { Disclosure } from "@anvil/ui/disclosure";
import { DotColumns } from "@anvil/ui/dot-columns";
import { Meter } from "@anvil/ui/meter";
import { usd } from "../threads/format";
import type { Snapshot } from "./types";

const UNITS = [0.1, 0.25, 0.5, 1, 2.5, 5, 10, 25];
const TALLEST = 12;

const date = (at: Date, options: Intl.DateTimeFormatOptions) =>
  at.toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });

export function Spend({ days, now }: { days: Snapshot["spend"]; now: number }) {
  const today = new Date(now);
  const month = date(today, { month: "long" });
  const elapsed = today.getUTCDate();
  const length = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0)).getUTCDate();
  const columns = Array.from({ length: elapsed }, (_, index) => {
    const at = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), index + 1));
    const value = days.find(({ day }) => day === at.toISOString().slice(0, 10))?.usd ?? 0;
    return { label: date(at, { day: "numeric", month: "short" }), value, text: usd(value) };
  });
  const total = columns.reduce((sum, { value }) => sum + value, 0);
  const expected = (total / elapsed) * length;
  const highest = Math.max(...columns.map(({ value }) => value));
  const unit = UNITS.find((size) => highest / size <= TALLEST) ?? highest / TALLEST;

  return (
    <div className="grid items-start gap-6 *:min-w-0 lg:grid-cols-2">
      <section className="grid gap-3">
        <h2>Estimated spend in {month}</h2>
        {total === 0 ? (
          <p>No machine has cost anything this month.</p>
        ) : (
          <>
            <DotColumns
              label={`Estimated spend for each day of ${month}. The table has every value.`}
              columns={columns}
              unit={unit}
            />
            <p className="text-sm text-muted-foreground">
              One dot is {usd(unit)}, rounded. A small dot is less than half of that. Each machine counts on the day it was
              created.
            </p>
            <Disclosure title="Every day as a table">
              <DataTable
                label="Estimated spend by day"
                className="max-h-80"
                rows={columns}
                rowKey={({ label }) => label}
                columns={[
                  { header: "Day", cell: ({ label }) => label },
                  { header: "Spend", numeric: true, cell: ({ text }) => text },
                ]}
              />
            </Disclosure>
          </>
        )}
      </section>
      <section className="grid gap-3">
        <h2>Budget reference</h2>
        <p>
          <strong className="text-lg">{usd(total)}</strong> estimated. Reference: ${monthlyBudgetUsd} a month
        </p>
        <Meter
          label="Estimated spend this month"
          valueText={`${usd(total)} of $${monthlyBudgetUsd}, about ${usd(expected)} expected by the end of ${month}`}
          value={total}
          max={monthlyBudgetUsd}
          expected={expected}
          legend={{ used: "Spent", expected: "Expected", rest: "Up to the reference" }}
        />
        <p className="text-sm text-muted-foreground">
          One dot is $1, rounded down. At this pace {month} ends near {usd(expected)}. The estimate uses list prices for
          machines and their disks. It leaves out other AWS costs and your Claude subscription.
        </p>
        <p className="text-sm text-muted-foreground">
          The reference is only for comparison. Passing it never stops or blocks anything.
        </p>
      </section>
    </div>
  );
}
