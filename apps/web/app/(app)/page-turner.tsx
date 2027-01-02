import { Button } from "@anvil/ui/components/ui/button";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Pick } from "./pick";

const SIZES = [25, 50, 100] as const;

type Props = {
  page: number;
  size: number;
  total: number;
  onTurn: (change: { page: number; size?: (typeof SIZES)[number] }) => void;
  // Which rows these are, in words.
  children: ReactNode;
};

// What is below a table that the server sends one page of.
export function PageTurner({ page, size, total, onTurn, children }: Props) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm">
      <p role="status" className="text-muted-foreground">
        {children}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Pick
          label="Rows"
          options={SIZES.map((rows) => ({ value: String(rows), label: String(rows) }))}
          value={String(size)}
          onChange={(rows) => onTurn({ size: SIZES.find((known) => String(known) === rows), page: 0 })}
        />
        <Button variant="secondary" disabled={page === 0} onClick={() => onTurn({ page: page - 1 })}>
          <ChevronLeft aria-hidden />
          Previous
        </Button>
        <Button variant="secondary" disabled={(page + 1) * size >= total} onClick={() => onTurn({ page: page + 1 })}>
          Next
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </div>
  );
}
