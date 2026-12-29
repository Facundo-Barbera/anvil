import type { ReactNode } from "react";
import { Icon } from "./icons";

const kinds = {
  info: { icon: "info", word: "Note" },
  success: { icon: "check", word: "Done" },
  warning: { icon: "alert", word: "Important" },
  error: { icon: "failed", word: "Problem" },
} as const;

export function Notice({ kind, children }: { kind: keyof typeof kinds; children: ReactNode }) {
  const { icon, word } = kinds[kind];
  return (
    <p className="notice" data-kind={kind} role={kind === "error" ? "alert" : "status"}>
      <Icon name={icon} />
      <span>
        <strong>{word}: </strong>
        {children}
      </span>
    </p>
  );
}
