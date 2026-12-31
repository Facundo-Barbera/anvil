import { ArrowDown, ArrowUp, ChevronRight, ChevronsUpDown } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { cn } from "./cn";
import { SideScroll } from "./side-scroll";

const small = {
  title: "phone:order-first phone:w-full",
  plain: "",
  hidden: "phone:hidden",
  row: "phone:grid phone:w-full phone:grid-cols-[7rem_minmax(0,1fr)] phone:gap-2 phone:before:text-muted-foreground phone:before:content-[attr(data-label)]",
};

type Column<Row, Key> = {
  header: string;
  cell: (row: Row) => ReactNode;
  numeric?: boolean;
  onSmall?: keyof typeof small;
  // What onSort of the table gets when this header is pressed.
  sort?: Key;
  // What the last line of the table says for all the rows.
  total?: ReactNode;
};

type DataTableProps<Row, Key extends string> = {
  label: string;
  columns: Column<Row, Key>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  // On a phone each row is a card. With details, the whole card opens them.
  stacked?: boolean;
  // The table scrolls in its own box, where the header, the totals and the first column stay.
  fixed?: boolean;
  sort?: { by: Key; down: boolean; onSort: (key: Key) => void };
  // Rows that follow each other and have the same key get one heading.
  groupOf?: (row: Row) => { key: string; label: ReactNode };
  // More about a row, below it, once somebody opens it.
  details?: { open: ReadonlySet<string>; onToggle: (key: string) => void; name: (row: Row) => string; of: (row: Row) => ReactNode };
};

export function DataTable<Row, Key extends string = string>({
  label,
  columns,
  rows,
  rowKey,
  stacked,
  fixed,
  sort,
  groupOf,
  details,
}: DataTableProps<Row, Key>) {
  const block = stacked && "phone:block";
  const cards = stacked && "phone:flex phone:flex-wrap phone:items-center phone:gap-x-3 phone:gap-y-2 phone:py-3";
  // Lines that belong to a row do not move with a cell that stays, so in a box they belong to the cells.
  const line = fixed ? ["border-b", stacked && "phone:border-b-0"] : "";
  // Cards have no box of their own that scrolls, so nothing stays in it.
  const first = (index: number) =>
    fixed &&
    index === 0 &&
    (stacked
      ? "desk:sticky desk:left-0 desk:z-10 desk:max-w-52 desk:min-w-48 desk:bg-background"
      : "sticky left-0 z-10 max-w-52 min-w-48 bg-background phone:max-w-40 phone:min-w-40");
  const gap = fixed ? "pr-3 last:pr-0" : "pr-6 last:pr-0";
  const right = fixed ? "text-right" : "text-right desk:pr-12";

  const table = (
    <table
      role="table"
      aria-label={label}
      className={cn("w-full text-left text-sm/5", fixed ? "border-separate border-spacing-0" : "border-collapse", block)}
    >
      <thead role="rowgroup" // Headers that sort are buttons, which must not be there unseen.
        className={cn(stacked && (sort ? "phone:hidden" : "phone:sr-only"), fixed && "sticky top-0 z-20")}>
        <tr role="row" className="border-b text-xs text-muted-foreground">
          {columns.map(({ header, numeric, sort: key }, index) => {
            const sorted = key !== undefined && sort?.by === key;
            const Arrow = !sorted ? ChevronsUpDown : sort.down ? ArrowDown : ArrowUp;
            return (
              <th
                key={header}
                role="columnheader"
                scope="col"
                aria-sort={key === undefined ? undefined : sorted ? (sort?.down ? "descending" : "ascending") : "none"}
                className={cn("py-2 align-top whitespace-nowrap", gap, numeric && right, line, fixed && "bg-background align-middle", first(index))}
              >
                {key !== undefined && sort ? (
                  <button
                    type="button"
                    onClick={() => sort.onSort(key)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-md hover:text-foreground touch:min-h-11",
                      numeric && "flex-row-reverse",
                      sorted && "text-foreground",
                    )}
                  >
                    {header}
                    <Arrow aria-hidden className="size-3 shrink-0" />
                  </button>
                ) : (
                  header
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody role="rowgroup" className={cn(block)}>
        {rows.map((row, at) => {
          const id = rowKey(row);
          const group = groupOf?.(row);
          const begins = group && (at === 0 || groupOf?.(rows[at - 1]).key !== group.key);
          const open = details?.open.has(id);
          return (
            <Fragment key={id}>
              {begins && (
                <tr role="row" className={cn(block)}>
                  <th role="rowheader" colSpan={columns.length} className={cn("border-b p-0", block)}>
                    <div className={cn("w-fit pt-5 pb-2 font-strong", fixed && (stacked ? "desk:sticky desk:left-0" : "sticky left-0"))}>{group.label}</div>
                  </th>
                </tr>
              )}
              <tr
                role="row"
                className={cn("border-b last:border-b-0", cards, stacked && details && ["phone:relative", open && "phone:border-b-0"])}
              >
                {columns.map(({ header, cell, numeric, onSmall = "row" }, index) => {
                  const content = cell(row);
                  return (
                    <td
                      key={header}
                      role="cell"
                      data-label={header}
                      className={cn(
                        "py-3 align-top",
                        gap,
                        numeric && [right, "whitespace-nowrap tabular-nums"],
                        !open && line,
                        first(index),
                        stacked && ["phone:p-0 phone:text-left text-sm/5", small[onSmall], content === null && "phone:hidden"],
                      )}
                    >
                      {details && index === 0 ? (
                        <div className="flex items-start gap-0.5">
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-controls={open ? `${id}-details` : undefined}
                            aria-label={`Details of ${details.name(row)}`}
                            onClick={() => details.onToggle(id)}
                            className={cn(
                              "-my-1.5 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-tint hover:text-foreground touch:-my-3 touch:-ml-3 touch:size-11",
                              stacked && "phone:after:absolute phone:after:inset-0",
                            )}
                          >
                            <ChevronRight aria-hidden className={cn("size-3.5 motion-safe:transition-transform", open && "rotate-90")} />
                          </button>
                          <div className="min-w-0 wrap-break-word">{content}</div>
                        </div>
                      ) : (
                        <div className="min-w-0 wrap-break-word">{content}</div>
                      )}
                    </td>
                  );
                })}
              </tr>
              {details && open && (
                <tr role="row" id={`${id}-details`} className={cn(block)}>
                  <td role="cell" colSpan={columns.length} className={cn("border-b p-0", block)}>
                    {/* As wide as what shows of the table, and it stays there. */}
                    <div className={cn("grid gap-3 pt-1 pb-4 *:min-w-0", fixed && (stacked ? "desk:sticky desk:left-0 desk:w-[100cqw]" : "sticky left-0 w-[100cqw]"))}>{details.of(row)}</div>
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
      {columns.some(({ total }) => total !== undefined) && (
        <tfoot role="rowgroup" className={cn(block, fixed && (stacked ? "desk:sticky desk:bottom-0 desk:z-20" : "sticky bottom-0 z-20"))}>
          <tr role="row" className={cn(cards)}>
            {columns.map(({ header, total, numeric, onSmall = "row" }, index) => (
              <td
                key={header}
                role="cell"
                data-label={header}
                className={cn(
                  "border-t py-3 align-top font-strong",
                  gap,
                  numeric && [right, "whitespace-nowrap tabular-nums"],
                  fixed && "bg-background",
                  first(index),
                  stacked && ["phone:border-t-0 phone:p-0 phone:text-left", small[onSmall], total === undefined && "phone:hidden"],
                )}
              >
                {total}
              </td>
            ))}
          </tr>
        </tfoot>
      )}
    </table>
  );

  if (fixed) {
    return (
      <SideScroll
        label={label}
        className={cn(
          "@container max-h-[min(70dvh,44rem)] overflow-auto overscroll-x-contain",
          stacked && "phone:max-h-none phone:overflow-visible",
        )}
      >
        {table}
      </SideScroll>
    );
  }
  return (
    <div role="group" aria-label={label} tabIndex={0} className="max-w-full overflow-auto">
      {table}
    </div>
  );
}
