import { DiffView } from "@anvil/ui/diff-view";
import { Facts } from "@anvil/ui/facts";
import { Markdown } from "@anvil/ui/markdown";
import { quotable } from "@anvil/ui/quote";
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
    <div {...quotable} data-section={section.id} className="grid gap-[inherit] *:min-w-0">
      {section.figure && <Figure key={section.figure} html={section.figure} />}
      {section.markdown && (
        <div className="[&_:is(p,li,h3,h4,blockquote)]:max-w-[76ch]">
          <Markdown document>{section.markdown}</Markdown>
        </div>
      )}
      {section.rows.length > 0 && (
        <Facts
          items={section.rows.map((row) => ({
            label: row.label,
            value: <Value row={row} removed={section.status === "removed"} />,
          }))}
        />
      )}
    </div>
  );
}
