import { cva, type VariantProps } from "class-variance-authority";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-sm font-medium whitespace-nowrap",
  {
    variants: {
      tone: {
        neutral: "border-input",
        attention: "border-primary bg-primary text-primary-foreground",
        problem: "border-2 border-primary",
        pending: "border-dotted border-input",
        closed: "border-dashed border-input text-muted-foreground",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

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
