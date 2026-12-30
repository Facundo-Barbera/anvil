import { cva, type VariantProps } from "class-variance-authority";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

const badgeVariants = cva("inline-flex items-center gap-1.5 text-sm whitespace-nowrap", {
  variants: {
    tone: {
      neutral: "font-medium",
      attention: "rounded-md bg-tint-strong px-2 py-1 font-strong",
      problem: "font-strong",
      closed: "text-muted-foreground",
    },
  },
  defaultVariants: { tone: "neutral" },
});

type StatusBadgeProps = VariantProps<typeof badgeVariants> & {
  icon: LucideIcon;
  children: ReactNode;
};

export function StatusBadge({ icon: Icon, tone, children }: StatusBadgeProps) {
  return (
    <span className={badgeVariants({ tone })}>
      <Icon aria-hidden className="size-4 shrink-0" />
      {children}
    </span>
  );
}
