import type { ReactNode } from "react";
import { cn } from "./cn";

const small = {
  title: "max-md:order-first max-md:w-full",
  plain: "",
  inline:
    "max-md:flex max-md:gap-1 max-md:text-sm max-md:text-muted-foreground max-md:before:content-[attr(data-label)]",
  hidden: "max-md:hidden",
  row: "max-md:grid max-md:w-full max-md:grid-cols-[7rem_minmax(0,1fr)] max-md:gap-2 max-md:before:text-muted-foreground max-md:before:content-[attr(data-label)]",
};

type Column<Row> = {
  header: string;
  cell: (row: Row) => ReactNode;
  numeric?: boolean;
  onSmall?: keyof typeof small;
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
            {columns.map(({ header, numeric, onSmall }) => (
              <th
                key={header}
                role="columnheader"
                scope="col"
                className={cn(
                  "py-2 pr-6 align-top whitespace-nowrap last:pr-0",
                  numeric && "text-right",
                  stacked && onSmall === "hidden" && small.hidden,
                )}
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className={cn(block)}>
          {rows.map((row) => (
            <tr
              key={rowKey(row)}
              role="row"
              className={cn(
                "border-b",
                stacked && "max-md:flex max-md:flex-wrap max-md:items-center max-md:gap-x-3 max-md:gap-y-2 max-md:py-3",
              )}
            >
              {columns.map(({ header, cell, numeric, onSmall = "row" }) => (
                <td
                  key={header}
                  role="cell"
                  data-label={header}
                  className={cn(
                    "py-3 pr-6 align-top last:pr-0",
                    numeric && "text-right whitespace-nowrap tabular-nums",
                    stacked && ["max-md:p-0 max-md:text-left", small[onSmall]],
                  )}
                >
                  <div className="min-w-0 wrap-break-word">{cell(row)}</div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
