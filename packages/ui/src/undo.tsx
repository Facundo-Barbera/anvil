import { Undo2 } from "lucide-react";
import { Button } from "./components/ui/button";
import { cn } from "./lib/utils";

type UndoBarProps = {
  // What just happened, and nothing when that is long ago.
  done: { text: string; undo?: () => void } | null;
  className?: string;
};

// Its place is always on the page, so that a screen reader says what comes into it.
export function UndoBar({ done, className }: UndoBarProps) {
  return (
    <div role="status" className={cn("empty:hidden", className)}>
      {done && (
        <div className="flex min-h-10 items-center gap-2 rounded-lg bg-card p-1 pl-3 text-sm text-card-foreground shadow-floating">
          <span className="min-w-0 flex-1 wrap-anywhere">{done.text}</span>
          {done.undo && (
            <Button variant="secondary" onClick={done.undo}>
              <Undo2 aria-hidden />
              Undo
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
