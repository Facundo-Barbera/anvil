import { CircleX, Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

const kinds = {
  info: { icon: Info, className: "border border-input" },
  warning: { icon: TriangleAlert, className: "border-2 border-dashed border-foreground" },
  error: { icon: CircleX, className: "border-2 border-foreground" },
};

type NoticeProps = { kind: keyof typeof kinds; title: string; children?: ReactNode };

export function Notice({ kind, title, children }: NoticeProps) {
  const { icon: Icon, className } = kinds[kind];
  return (
    <div role={kind === "error" ? "alert" : undefined} className={`flex gap-2 rounded-lg bg-card p-3 ${className}`}>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="grid min-w-0 flex-1 justify-items-start gap-1 wrap-anywhere">
        <strong>{title}</strong>
        {children}
      </div>
    </div>
  );
}
