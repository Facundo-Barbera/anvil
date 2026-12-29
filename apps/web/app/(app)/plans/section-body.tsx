import { DiffView } from "@anvil/ui/diff-view";
import { Facts } from "@anvil/ui/facts";
import type { ComparedSection } from "@/lib/plans/compare";

type Row = ComparedSection["rows"][number];

function Value({ row: { text, list, before }, removed }: { row: Row; removed: boolean }) {
  if (removed) return <DiffView before={text} after="" />;
  if (before !== undefined && before !== text) return <DiffView before={before} after={text} />;
  if (!list) return <p className="max-w-[76ch]">{text}</p>;
  return (
    <ol className="grid list-decimal gap-1 pl-6">
      {text.split("\n").map((line, index) => (
        <li key={index}>{line}</li>
      ))}
    </ol>
  );
}

export function SectionBody({ section }: { section: ComparedSection }) {
  return (
    <Facts
      items={section.rows.map((row) => ({
        label: row.label,
        value: <Value row={row} removed={section.status === "removed"} />,
      }))}
    />
  );
}
