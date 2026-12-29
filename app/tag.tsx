import type { ReactNode } from "react";
import { Icon, type IconName } from "./icons";

type Props = {
  icon: IconName;
  tone?: "attention" | "problem" | "closed";
  children: ReactNode;
};

export function Tag({ icon, tone, children }: Props) {
  return (
    <span className="tag" data-tone={tone}>
      <Icon name={icon} />
      {children}
    </span>
  );
}
