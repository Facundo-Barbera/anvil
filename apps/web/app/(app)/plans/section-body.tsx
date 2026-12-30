import { DiffView } from "@anvil/ui/diff-view";
import { Facts } from "@anvil/ui/facts";
import type { ComparedSection } from "@/lib/plans/compare";
import { Figure } from "./figure";

type Row = ComparedSection["rows"][number];

function Value({ row: { text, before }, removed }: { row: Row; removed: boolean }) {
  if (removed) return <DiffView before={text} after="" />;
  if (before !== undefined && before !== text) return <DiffView before={before} after={text} />;
  return <p className="max-w-[76ch]">{text}</p>;
}

export function SectionBody({ section }: { section: ComparedSection }) {
  return (
    <>
      {section.figure && <Figure key={section.figure} html={section.figure} />}
      {section.rows.length > 0 && (
        <Facts
          items={section.rows.map((row) => ({
            label: row.label,
            value: <Value row={row} removed={section.status === "removed"} />,
          }))}
        />
      )}
    </>
  );
}
