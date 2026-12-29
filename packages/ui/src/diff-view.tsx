import { Minus, Plus } from "lucide-react";

type Line = { kind: "same" | "removed" | "added"; text: string };

const toLines = (text: string) => text.split(/\n+|(?<=[.?!])\s+/).filter((line) => line.trim());

function compare(before: string[], after: string[]) {
  const common = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      common[i][j] =
        before[i] === after[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);

  const lines: Line[] = [];
  let added: Line[] = [];
  let i = 0;
  let j = 0;
  while (i < before.length || j < after.length) {
    if (i < before.length && j < after.length && before[i] === after[j]) {
      lines.push(...added, { kind: "same", text: before[i++] });
      added = [];
      j++;
    } else if (i < before.length && (j >= after.length || common[i + 1][j] >= common[i][j + 1])) {
      lines.push({ kind: "removed", text: before[i++] });
    } else {
      added.push({ kind: "added", text: after[j++] });
    }
  }
  return [...lines, ...added];
}

function DiffLine({ kind, text }: Line) {
  if (kind === "same") return <p className="whitespace-pre-wrap">{text}</p>;
  const removed = kind === "removed";
  const Icon = removed ? Minus : Plus;
  const Tag = removed ? "del" : "ins";
  return (
    <div
      className={`flex gap-2 rounded-md border-foreground p-2 ${removed ? "border border-dashed" : "border-2"}`}
    >
      <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <Tag className={`min-w-0 flex-1 whitespace-pre-wrap ${removed ? "line-through" : "no-underline"}`}>
        <span className="sr-only">{removed ? "Removed: " : "Added: "}</span>
        {text}
      </Tag>
    </div>
  );
}

export function DiffLegend() {
  return (
    <div className="flex flex-wrap gap-2 text-sm">
      <DiffLine kind="removed" text="Removed text" />
      <DiffLine kind="added" text="Added text" />
    </div>
  );
}

export function DiffView({ before, after }: { before: string; after: string }) {
  return (
    <div className="grid max-w-[76ch] gap-2 wrap-anywhere">
      {compare(toLines(before), toLines(after)).map((line, index) => (
        <DiffLine key={index} {...line} />
      ))}
    </div>
  );
}
