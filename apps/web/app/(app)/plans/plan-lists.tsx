"use client";

import { modelName, models, type ModelChoice } from "@anvil/protocol";
import { DataTable } from "@anvil/ui/data-table";
import { quotable } from "@anvil/ui/quote";
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import type { ComparedSection } from "@/lib/plans/compare";
import type { Remark } from "@anvil/server/plans/threads";
import { CommentButton, SectionComment, type Comments } from "./section-comment";
import { SectionBody } from "./section-body";
import { SectionStatus } from "./section-status";

type ListProps<Kind extends "step" | "risk"> = {
  sections: ComparedSection<Kind>[];
  // The version it is compared with.
  before?: number;
  open: ReadonlySet<string>;
  onToggle: (id: string) => void;
  comments: Comments | null;
  remarks: Remark[];
};

type Section = ComparedSection<"step" | "risk">;

const nameOf = ({ line, number }: Section) => `${line.kind} ${number}`;
const isGone = ({ status }: Section) => status === "removed";

// One line of text, and two on a phone. All of it shows when the row is opened.
function Short({ id, children }: { id: string; children: ReactNode }) {
  return (
    <span {...quotable} data-section={id} className="line-clamp-1 phone:line-clamp-2">
      {children}
    </span>
  );
}

const Word = ({ label, children }: { label: string; children: ReactNode }) => (
  <span className="whitespace-nowrap">
    <span className="text-muted-foreground desk:hidden">{label} </span>
    {children}
  </span>
);

// The columns at the end of both lists, and what a row shows once it is open.
const endColumns = <Row extends Section>({ before, comments }: Pick<ListProps<"step">, "before" | "comments">) => [
  ...(before === undefined ? [] : [{ header: `Since version ${before}`, onSmall: "plain" as const, cell: (row: Row) => <SectionStatus section={row} /> }]),
  ...(comments
    ? [
        {
          header: "Comments",
          onSmall: "plain" as const,
          cell: (row: Row) =>
            isGone(row) ? null : (
              // On a phone an open row has the button below, and a closed one only says that there is a comment.
              <div className={comments.texts[row.id] === undefined ? "-my-1.5 phone:hidden" : "-my-1.5"}>
                <CommentButton id={row.id} name={nameOf(row)} comments={comments} short />
              </div>
            ),
        },
      ]
    : []),
];

const detailsOf = <Row extends Section>({ open, onToggle, comments, remarks }: Pick<ListProps<"step">, "open" | "onToggle" | "comments" | "remarks">, title: (row: Row) => ReactNode) => ({
  open,
  onToggle,
  name: nameOf,
  of: (row: Row) => (
    <>
      {title(row)}
      <SectionBody section={row} />
      {isGone(row) && <p className="text-muted-foreground">This is gone from the new version. To bring it back, comment on the whole plan.</p>}
      <SectionComment id={row.id} name={nameOf(row)} comments={isGone(row) ? null : comments} remarks={remarks} />
      {comments && !isGone(row) && comments.texts[row.id] === undefined && (
        <div className="desk:hidden">
          <CommentButton id={row.id} name={nameOf(row)} comments={comments} />
        </div>
      )}
    </>
  ),
});

type StepListProps = ListProps<"step"> & {
  // The model of the work. Left out while the plan is written, before anybody knows it.
  choice?: ModelChoice;
  // Whether the plan can run as a flow, where small steps have a model of their own.
  flow: boolean;
};

export function StepList({ sections, choice, flow, ...list }: StepListProps) {
  return (
    <DataTable
      label="Steps"
      stacked
      rows={sections}
      rowKey={({ id }) => id}
      columns={[
        {
          header: "Step",
          onSmall: "title",
          cell: ({ id, number, title }) => (
            <Short id={id}>
              {number}. {title}
            </Short>
          ),
        },
        { header: "Stream", onSmall: "plain", cell: (row) => (isGone(row) ? null : <Word label="Stream">{row.line.stream ?? "Last check"}</Word>) },
        {
          header: "Waits for",
          onSmall: "plain",
          cell: (row) => (isGone(row) ? null : <Word label="Waits for">{[...row.line.needs, ...(row.line.asks ? ["your answer"] : [])].join(", ") || "nothing"}</Word>),
        },
        ...(choice
          ? [
              {
                header: "Model",
                onSmall: "plain" as const,
                cell: (row: ComparedSection<"step">) => (isGone(row) ? null : <span className="whitespace-nowrap">{flow && row.line.small && choice.agent === "claude" ? models.sonnet.name : modelName(choice)}</span>),
              },
            ]
          : []),
        ...endColumns<ComparedSection<"step">>(list),
      ]}
      details={detailsOf(list, ({ title }) => (
        <p className="max-w-[76ch] font-medium">{title}</p>
      ))}
    />
  );
}

export function RiskList({ sections, ...list }: ListProps<"risk">) {
  return (
    <DataTable
      label="Risks"
      stacked
      rows={sections}
      rowKey={({ id }) => id}
      columns={[
        {
          header: "Risk",
          onSmall: "title",
          cell: ({ id, number, title }) => (
            <Short id={id}>
              {number}. {title}
            </Short>
          ),
        },
        {
          header: "Mitigation",
          cell: ({ id, line: { wayBack } }) =>
            wayBack === null ? (
              <span className="inline-flex items-center gap-1.5 font-strong whitespace-nowrap">
                <TriangleAlert aria-hidden className="size-4 shrink-0" />
                No way back
              </span>
            ) : (
              <Short id={id}>{wayBack}</Short>
            ),
        },
        ...endColumns<ComparedSection<"risk">>(list),
      ]}
      details={detailsOf(list, () => null)}
    />
  );
}
