import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./cn";

export function Steps({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ol aria-label={label} className="grid gap-2 *:min-w-0">
      {children}
    </ol>
  );
}

// Steps that run at the same time stand side by side where there is room, and share a bar and a line of words.
export function StepGroup({ words, children }: { words?: string; children: ReactNode }) {
  if (!words) return <li>{children}</li>;
  return (
    <li className="grid gap-2 border-l-2 border-tint-strong pl-3 *:min-w-0">
      <span className="text-xs text-muted-foreground">{words}</span>
      <div className="grid gap-2 *:min-w-0 desk:grid-cols-[repeat(auto-fit,minmax(15rem,1fr))]">{children}</div>
    </li>
  );
}

type StepProps = { icon: LucideIcon; busy?: boolean; quiet?: boolean; title: string; state: string; note?: ReactNode; children?: ReactNode };

export function Step({ icon: Icon, busy, quiet, title, state, note, children }: StepProps) {
  return (
    <div className={cn("grid grid-cols-[1rem_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg px-4 py-3 text-sm", quiet ? "text-muted-foreground" : "bg-tint")}>
      <Icon aria-hidden className={cn("mt-0.5 size-4", busy && "motion-safe:animate-spin")} />
      <div className="grid gap-1 wrap-anywhere *:min-w-0">
        <span className={quiet ? undefined : "font-medium"}>{title}</span>
        <span className="text-xs text-muted-foreground">
          <span className={quiet ? undefined : "font-medium text-foreground"}>{state}</span>
          {note}
        </span>
        {children}
      </div>
    </div>
  );
}
