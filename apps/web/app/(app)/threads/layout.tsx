import type { ReactNode } from "react";

export default function ThreadsLayout({ children }: { children: ReactNode }) {
  return <div className="legacy">{children}</div>;
}
