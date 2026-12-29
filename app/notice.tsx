import type { ReactNode } from "react";
import { Icon } from "./icons";

export function Notice({ kind, children }: { kind: "error" | "info"; children: ReactNode }) {
  return (
    <p className="notice" data-kind={kind} role={kind === "error" ? "alert" : "status"}>
      <Icon name={kind === "error" ? "alert" : "check"} />
      <span>
        {kind === "error" && <strong>Problem: </strong>}
        {children}
      </span>
    </p>
  );
}
