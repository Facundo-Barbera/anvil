import { StatusBadge } from "@anvil/ui/status-badge";
import { Equal, Minus, Pencil, Plus } from "lucide-react";
import type { ComponentProps } from "react";
import type { ComparedSection } from "@/lib/plans/compare";

const looks: Record<ComparedSection["status"], { word: string } & Pick<ComponentProps<typeof StatusBadge>, "icon" | "tone">> = {
  same: { word: "Same", icon: Equal, tone: "closed" },
  changed: { word: "Changed", icon: Pencil },
  new: { word: "New", icon: Plus, tone: "problem" },
  removed: { word: "Removed", icon: Minus, tone: "closed" },
};

// What became of a section since the version it is compared with.
export function SectionStatus({ section: { status, was } }: { section: ComparedSection }) {
  const { word, icon, tone } = looks[status];
  return (
    <StatusBadge icon={icon} tone={tone}>
      {word}
      {was !== undefined && `, was ${was}`}
    </StatusBadge>
  );
}
