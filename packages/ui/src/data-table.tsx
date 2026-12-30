import type { ReactNode } from "react";
import { cn } from "./cn";

const small = {
  title: "phone:order-first phone:w-full",
  plain: "",
  row: "phone:grid phone:w-full phone:grid-cols-[7rem_minmax(0,1fr)] phone:gap-2 phone:before:text-muted-foreground phone:before:content-[attr(data-label)]",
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
};

export function DataTable<Row>({ label, columns, rows, rowKey, stacked }: DataTableProps<Row>) {
  const block = stacked && "phone:block";
  return (
    <div role="group" aria-label={label} tabIndex={0} className="max-w-full overflow-auto">
      <table role="table" aria-label={label} className={cn("w-full border-collapse text-left text-sm/5", block)}>
        <thead role="rowgroup" className={cn(stacked && "phone:sr-only")}>
          <tr role="row" className="border-b text-xs text-muted-foreground">
            {columns.map(({ header, numeric }) => (
              <th
                key={header}
                role="columnheader"
                scope="col"
                className={cn("py-2 pr-6 align-top whitespace-nowrap last:pr-0", numeric && "text-right desk:pr-12")}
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
                "border-b last:border-b-0",
                stacked && "phone:flex phone:flex-wrap phone:items-center phone:gap-x-3 phone:gap-y-2 phone:py-3",
              )}
            >
              {columns.map(({ header, cell, numeric, onSmall = "row" }) => (
                <td
                  key={header}
                  role="cell"
                  data-label={header}
                  className={cn(
                    "py-3 pr-6 align-top last:pr-0",
                    numeric && "text-right whitespace-nowrap tabular-nums desk:pr-12",
                    stacked && ["phone:p-0 phone:text-left text-sm/5", small[onSmall]],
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
