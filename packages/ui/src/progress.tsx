import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./lib/utils";

type ProgressProps = {
  label: string;
  // Said next to the bar too, because the bar alone does not tell an estimate from a measure.
  valueText: string;
  // From 0 to 1. Without it nobody knows how far it is, and the bar only shows that something goes on.
  value?: number;
  estimated?: boolean;
};

export function Progress({ label, valueText, value, estimated }: ProgressProps) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuetext={valueText}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value === undefined ? undefined : Math.round(value * 100)}
      className="h-1.5 w-full overflow-hidden rounded-md bg-accent"
      suppressHydrationWarning
    >
      <div
        className={cn("h-full rounded-md", estimated ? "progress-estimated" : "bg-foreground", value === undefined ? "progress-unknown" : "motion-safe:transition-[width] motion-safe:duration-1000 motion-safe:ease-linear")}
        style={value === undefined ? undefined : { width: `${value * 100}%` }}
        suppressHydrationWarning
      />
    </div>
  );
}

export function StepList({ label, children }: { label: string; children: ReactNode }) {
  return <ol aria-label={label} className="grid gap-2">{children}</ol>;
}

type StepItemProps = { icon: LucideIcon; label: string; state: string; time?: ReactNode; busy?: boolean; quiet?: boolean; children?: ReactNode };

export function StepItem({ icon: Icon, label, state, time, busy, quiet, children }: StepItemProps) {
  return (
    <li className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2 text-sm">
      <Icon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", quiet && "text-muted-foreground", busy && "motion-safe:animate-spin")} />
      <div className="grid gap-1">
        <div className="flex items-baseline justify-between gap-3">
          <span className={cn("min-w-0 wrap-anywhere", quiet ? "text-muted-foreground" : "font-medium")}>{label}</span>
          <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
            {state}
            {time && <>, {time}</>}
          </span>
        </div>
        {children}
      </div>
    </li>
  );
}
