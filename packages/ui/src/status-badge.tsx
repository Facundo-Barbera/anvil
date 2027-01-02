import { cva, type VariantProps } from "class-variance-authority";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./lib/utils";

const badgeVariants = cva("inline-flex items-center gap-1.5 text-sm whitespace-nowrap", {
  variants: {
    tone: {
      neutral: "font-medium",
      attention: "rounded-md bg-accent px-2 py-1 font-strong",
      problem: "font-strong",
      closed: "text-muted-foreground",
    },
  },
  defaultVariants: { tone: "neutral" },
});

type StatusBadgeProps = VariantProps<typeof badgeVariants> & {
  icon: LucideIcon;
  busy?: boolean;
  children: ReactNode;
};

export function StatusBadge({ icon: Icon, busy, tone, children }: StatusBadgeProps) {
  return (
    <span className={badgeVariants({ tone })}>
      <Icon aria-hidden className={cn("size-4 shrink-0", busy && "motion-safe:animate-spin")} />
      {children}
    </span>
  );
}
