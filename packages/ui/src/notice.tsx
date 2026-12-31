import { CircleX, Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

const kinds = {
  info: { icon: Info, className: "bg-tint" },
  warning: { icon: TriangleAlert, className: "bg-tint-strong" },
  error: { icon: CircleX, className: "bg-tint-strong" },
};

type NoticeProps = { kind: keyof typeof kinds; title: ReactNode; children?: ReactNode };

export function Notice({ kind, title, children }: NoticeProps) {
  const { icon: Icon, className } = kinds[kind];
  return (
    <div role={kind === "error" ? "alert" : undefined} className={`flex gap-3 rounded-lg px-4 py-3 text-sm/5 ${className}`}>
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="grid min-w-0 flex-1 justify-items-start gap-1 wrap-anywhere">
        <strong>{title}</strong>
        {children}
      </div>
    </div>
  );
}
