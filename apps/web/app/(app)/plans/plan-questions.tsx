"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Textarea } from "@anvil/ui/components/ui/textarea";
import { quotable } from "@anvil/ui/quote";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Check, Pencil, Undo2 } from "lucide-react";
import type { ComparedSection } from "@/lib/plans/compare";
import type { Remark } from "@anvil/server/plans/threads";
import { CommentButton, SectionComment, type Comments } from "./section-comment";
import { SectionBody } from "./section-body";
import { SectionStatus } from "./section-status";

// The answers that are not the recommended ones, by question. Once they are decided there is no way to write them.
export type Answers = { texts: Record<string, string>; write?: (id: string, text: string | null) => void };

type Props = {
  sections: ComparedSection<"question">[];
  before?: number;
  answers: Answers;
  comments: Comments | null;
  remarks: Remark[];
};

export function PlanQuestions({ sections, before, answers: { texts, write }, comments, remarks }: Props) {
  return (
    <ol className="divide-y">
      {sections.map((section) => {
        const { id, number, title, status, line } = section;
        const removed = status === "removed";
        const name = `question ${number}`;
        const answer = removed ? undefined : texts[id];
        const written = answer !== undefined;
        return (
          <li key={id} className="grid gap-3 py-4 first:pt-0 last:pb-0 *:min-w-0">
            <div className="grid gap-x-6 gap-y-2 *:min-w-0 desk:grid-cols-2">
              <div className="grid content-start gap-1">
                <p {...quotable} data-section={id} className="font-medium wrap-anywhere">
                  {number}. {title}
                </p>
                <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
                  {before !== undefined && <SectionStatus section={section} />}
                  <StatusBadge icon={written ? Pencil : Check} tone={written ? "neutral" : "closed"}>
                    {!written ? "Recommended answer" : write ? "Your answer" : "Answered in the approval"}
                  </StatusBadge>
                  {written && write && (
                    <Button variant="ghost" onClick={() => write(id, null)}>
                      <Undo2 aria-hidden />
                      Use the recommended one
                    </Button>
                  )}
                  {!removed && <CommentButton id={id} name={name} comments={comments} short />}
                </div>
              </div>
              <div className="grid content-start">
                {write && !removed ? (
                  <Textarea
                    aria-label={`Answer to ${name}`}
                    className="min-h-8"
                    rows={1}
                    value={answer ?? line.recommendation}
                    onChange={({ target: { value } }) => write(id, value === line.recommendation ? null : value)}
                    // Without an answer the recommended one holds, so it shows again.
                    onBlur={() => written && !answer.trim() && write(id, null)}
                  />
                ) : (
                  <p {...quotable} data-section={id} className="wrap-anywhere">
                    {answer ?? line.recommendation}
                  </p>
                )}
                {written && <p className="pt-1 text-sm text-muted-foreground wrap-anywhere">Recommended: {line.recommendation}</p>}
              </div>
            </div>
            {status === "changed" && <SectionBody section={{ ...section, rows: section.rows.filter(({ text, before }) => text !== before) }} />}
            <SectionComment id={id} name={name} comments={removed ? null : comments} remarks={remarks} />
          </li>
        );
      })}
    </ol>
  );
}
