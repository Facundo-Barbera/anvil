import type { ReactNode } from "react";
import { cn } from "./cn";

type Column<Row> = {
  header: string;
  cell: (row: Row) => ReactNode;
  numeric?: boolean;
};

type DataTableProps<Row> = {
  label: string;
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  stacked?: boolean;
  className?: string;
};

export function DataTable<Row>({ label, columns, rows, rowKey, stacked, className }: DataTableProps<Row>) {
  const block = stacked && "max-md:block";
  return (
    <div role="group" aria-label={label} tabIndex={0} className={cn("max-w-full overflow-auto", className)}>
      <table role="table" aria-label={label} className={cn("w-full border-collapse text-left", block)}>
        <thead role="rowgroup" className={cn(stacked && "max-md:sr-only")}>
          <tr role="row" className="border-b text-muted-foreground">
            {columns.map(({ header, numeric }) => (
              <th
                key={header}
                role="columnheader"
                scope="col"
                className={cn("py-2 pr-4 align-top last:pr-0", numeric && "text-right")}
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className={cn(block)}>
          {rows.map((row) => (
            <tr key={rowKey(row)} role="row" className={cn("border-b", stacked && "max-md:block max-md:py-2")}>
              {columns.map(({ header, cell, numeric }) => (
                <td
                  key={header}
                  role="cell"
                  data-label={header}
                  className={cn(
                    "py-3 pr-4 align-top last:pr-0",
                    numeric && "text-right tabular-nums",
                    stacked &&
                      "max-md:grid max-md:grid-cols-[7rem_minmax(0,1fr)] max-md:gap-2 max-md:py-1 max-md:pr-0 max-md:text-left max-md:before:text-muted-foreground max-md:before:content-[attr(data-label)]",
                  )}
                >
                  <div className="min-w-0 wrap-anywhere">{cell(row)}</div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
