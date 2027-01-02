"use client";

import type { ModelChoice } from "@anvil/protocol";
import { Button } from "@anvil/ui/components/ui/button";
import { Card, CardHeader, CardTitle } from "@anvil/ui/card";
import { Disclosure } from "@anvil/ui/disclosure";
import { QuoteButton } from "@anvil/ui/quote";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { ComparedSection, SectionKind } from "@/lib/plans/compare";
import type { Remark } from "@anvil/server/plans/threads";
import { addQuote, writeIn } from "../drafts";
import { RiskList, StepList } from "./plan-lists";
import { PlanQuestions, type Answers } from "./plan-questions";
import { CommentButton, commentField, RemarkQuote, SectionComment, type Comments } from "./section-comment";
import { SectionBody } from "./section-body";
import { SectionStatus } from "./section-status";

export type PlanViewProps = {
  sections: ComparedSection[];
  // The version it is compared with.
  before?: number;
  // What was asked about these sections.
  remarks: Remark[];
  // The model of the work.
  choice?: ModelChoice;
  flow?: boolean;
  // The answers of an approval that are not the recommended ones, by question.
  answered?: Record<string, string>;
};

export type Writing = Pick<Comments, "texts" | "write" | "remove"> & {
  answers: Answers;
  // Takes a quote of what cannot have a comment of its own.
  onQuote: (text: string) => void;
};

const has =
  <Kind extends SectionKind>(kind: Kind) =>
  (section: ComparedSection): section is ComparedSection<Kind> =>
    section.line.kind === kind;

const counted = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

// A plan, from the JSON it is stored as, so that every version there ever was looks like this. With writing it takes a review.
export function PlanView({ sections, before, remarks, choice, flow = false, answered, writing }: PlanViewProps & { writing?: Writing }) {
  // What was asked for shows with its answer.
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(remarks.map(({ section_id }) => section_id)));

  const start = (id: string, quote?: string) => {
    if (!writing) return;
    const text = writing.texts[id] ?? "";
    writing.write(id, quote ? addQuote(quote)(text) : text);
    setOpen((now) => new Set(now).add(id));
    writeIn(commentField(id));
  };
  const comments: Comments | null = writing ? { ...writing, start } : null;

  const toggle = (id: string) =>
    setOpen((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const parts = sections.filter(has("part"));
  const details = sections.filter(has("details"));
  const steps = sections.filter(has("step"));
  const risks = sections.filter(has("risk"));
  const questions = sections.filter(has("question"));

  const planned = steps.filter(({ status }) => status !== "removed");
  const streams = new Set(planned.flatMap(({ line }) => line.stream ?? [])).size;

  const shown = new Set([...sections.map(({ id }) => id), "steps", "risks", "questions"]);
  const list = { before, open, onToggle: toggle, comments, remarks };

  // A list of the plan as a whole, which can have a comment too.
  const group = (id: "steps" | "risks" | "questions", title: string, about: string, content: ReactNode, rows: ComparedSection[] = []) => {
    const all = rows.length > 0 && rows.every((row) => open.has(row.id));
    return (
      <Card aria-label={title}>
        <CardHeader>
          <CardTitle>{title}</CardTitle>
          <div className="flex flex-wrap gap-1">
            {rows.length > 0 && (
              <Button
                variant="ghost"
                onClick={() =>
                  setOpen((now) => {
                    const ids = rows.map((row) => row.id);
                    return new Set(all ? [...now].filter((item) => !ids.includes(item)) : [...now, ...ids]);
                  })
                }
              >
                {all ? <ChevronsDownUp aria-hidden /> : <ChevronsUpDown aria-hidden />}
                {all ? "Close all" : "Open all"}
              </Button>
            )}
            <CommentButton id={id} name={`the ${id}`} comments={comments} />
          </div>
        </CardHeader>
        <p className="text-sm text-muted-foreground">{about}</p>
        {content}
        <SectionComment id={id} name={`the ${id}`} comments={comments} remarks={remarks} />
      </Card>
    );
  };

  return (
    <div className="grid gap-4 *:min-w-0">
      {writing && (
        <QuoteButton
          comment
          onQuote={(text, from) => {
            const id = from.getAttribute("data-section");
            const section = sections.find((item) => item.id === id);
            if (section && section.status !== "removed") start(section.id, text);
            else writing.onQuote(text);
          }}
        />
      )}
      {remarks
        .filter(({ section_id }) => !shown.has(section_id))
        .map((remark, index) => (
          <RemarkQuote key={index} remark={remark} title={remark.section_id === "identity" ? "Title and identity" : "Whole plan"} />
        ))}
      {parts.map((section) => {
        const { id, title, status } = section;
        const name = `"${title}"`;
        const mine = status === "removed" ? null : comments;
        return (
          <Card key={id} aria-label={title}>
            <CardHeader>
              <CardTitle>{title}</CardTitle>
              <div className="flex flex-wrap items-center gap-2">
                {before !== undefined && <SectionStatus section={section} />}
                <CommentButton id={id} name={name} comments={mine} />
              </div>
            </CardHeader>
            <SectionBody section={section} />
            <SectionComment id={id} name={name} comments={mine} remarks={remarks} />
          </Card>
        );
      })}
      {group(
        "steps",
        "Steps",
        `${counted(planned.length, "step")} in ${counted(streams, "stream")}. The steps of a stream go one after the other, and streams go side by side.`,
        <StepList {...list} sections={steps} choice={choice} flow={flow} />,
        steps,
      )}
      {group(
        "risks",
        "Risks",
        risks.length ? "Each risk with how it is undone." : "The plan names no risks.",
        risks.length > 0 && <RiskList {...list} sections={risks} />,
        risks,
      )}
      {group(
        "questions",
        "Questions",
        !questions.length ? "The plan has no open questions." : writing ? "The recommended answers are filled in. Change only the ones you disagree with." : "Each question with its answer.",
        questions.length > 0 && <PlanQuestions sections={questions} before={before} answers={writing?.answers ?? { texts: answered ?? {} }} comments={comments} remarks={remarks} />,
      )}
      {details.length > 0 && (
        <Card aria-label="Details">
          <CardTitle>Details</CardTitle>
          <div className="grid gap-1 *:min-w-0">
            {details.map((section) => {
              const { id, title, status } = section;
              const mine = status === "removed" ? null : comments;
              return (
                <Disclosure
                  key={id}
                  title={title}
                  defaultOpen={before !== undefined && status !== "same"}
                  badge={
                    <>
                      {before !== undefined && <SectionStatus section={section} />}
                      {mine?.texts[id] !== undefined && <span className="text-sm">1 comment</span>}
                    </>
                  }
                >
                  <SectionBody section={section} />
                  <SectionComment id={id} name={`"${title}"`} comments={mine} remarks={remarks} />
                  <div>
                    <CommentButton id={id} name={`"${title}"`} comments={mine} />
                  </div>
                </Disclosure>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
}
