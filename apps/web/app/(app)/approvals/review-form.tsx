"use client";

import { Button } from "@anvil/ui/button";
import { Card, CardFooter, CardHeader } from "@anvil/ui/card";
import { Disclosure } from "@anvil/ui/disclosure";
import { Field, Textarea } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { StatusBadge } from "@anvil/ui/status-badge";
import { ToggleGroup, ToggleGroupItem } from "@anvil/ui/toggle-group";
import { Check, Equal, Minus, Pencil, Plus, Send } from "lucide-react";
import { useActionState, useState, type ComponentProps } from "react";
import type { ComparedSection } from "@/lib/plans/compare";
import { SectionBody } from "../plans/section-body";
import { review } from "./actions";

type Look = {
  word: string;
  border?: ComponentProps<typeof Disclosure>["border"];
} & Pick<ComponentProps<typeof StatusBadge>, "icon" | "tone">;

const looks: Record<ComparedSection["status"], Look> = {
  same: { word: "Same", icon: Equal, tone: "closed" },
  changed: { word: "Changed", icon: Pencil },
  new: { word: "New", icon: Plus, tone: "problem", border: "strong" },
  removed: { word: "Removed", icon: Minus, tone: "closed", border: "dashed" },
};

type Remark = { sectionId: string; text: string };

type Props = {
  threadId: string;
  plan: { version: number; sha256: string };
  sections: ComparedSection[];
  before: { version: number; askedBy: string; remarks: Remark[] } | null;
};

export function ReviewForm({ threadId, plan, sections, before }: Props) {
  const [state, action, pending] = useActionState(review, {});
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");

  const open = sections.filter(({ status }) => status !== "removed");
  const marked = open.filter(({ id }) => marks[id]).length;
  const wanted = open.filter(({ id }) => marks[id] === "change").length;

  return (
    <form action={action} className="grid gap-3 *:min-w-0">
      <input type="hidden" name="thread_id" value={threadId} />
      <input type="hidden" name="plan_version" value={plan.version} />
      <input type="hidden" name="plan_sha256" value={plan.sha256} />
      {sections.map((section) => {
        const { id, title, status, previousId } = section;
        const { word, icon, tone, border } = looks[status];
        const removed = status === "removed";
        const mark = removed ? "" : (marks[id] ?? "");
        return (
          <Disclosure
            key={`${before?.version}:${removed}:${id}`}
            title={removed ? `${title} (from version ${before?.version})` : title}
            border={before ? border : undefined}
            defaultOpen={!before || status !== "same"}
            badge={
              <>
                {before && (
                  <StatusBadge icon={icon} tone={tone}>
                    {word}
                  </StatusBadge>
                )}
                {mark === "ok" && <StatusBadge icon={Check}>Looks good</StatusBadge>}
                {mark === "change" && (
                  <StatusBadge icon={Pencil} tone="attention">
                    Needs changes
                  </StatusBadge>
                )}
              </>
            }
          >
            {before?.remarks
              .filter(({ sectionId }) => sectionId === previousId)
              .map(({ text }) => (
                <blockquote key={text} className="border-l-2 border-input px-3 py-2 whitespace-pre-wrap wrap-anywhere">
                  {before.askedBy} asked in version {before.version}: {text}
                </blockquote>
              ))}
            <SectionBody section={section} />
            {removed ? (
              <p className="text-sm text-muted-foreground">
                This part is gone from the new version. To bring it back, comment on the whole plan.
              </p>
            ) : (
              <ToggleGroup
                type="single"
                aria-label={`Your review of ${title}`}
                value={mark}
                onValueChange={(value: string) => setMarks({ ...marks, [id]: value })}
              >
                <ToggleGroupItem value="ok">
                  <Check aria-hidden />
                  Looks good
                </ToggleGroupItem>
                <ToggleGroupItem value="change">
                  <Pencil aria-hidden />
                  Needs changes
                </ToggleGroupItem>
              </ToggleGroup>
            )}
            {mark === "change" && (
              <Field label="What should change?">
                <Textarea
                  name={`comment:${id}`}
                  maxLength={4000}
                  value={comments[id] ?? ""}
                  onChange={(event) => setComments({ ...comments, [id]: event.target.value })}
                />
              </Field>
            )}
          </Disclosure>
        );
      })}
      <Card id="decision" tabIndex={-1} aria-label="Your decision" className="mt-3 scroll-mt-4 border-2 border-foreground">
        <CardHeader>
          <strong>
            {wanted > 0
              ? `${wanted} ${wanted === 1 ? "section needs" : "sections need"} changes`
              : `${marked} of ${open.length} sections marked`}
          </strong>
          <span className="text-sm text-muted-foreground">You decide on the whole version</span>
        </CardHeader>
        <Field label={wanted > 0 ? "Comment on the whole plan" : "Note or comment on the whole plan"} note="optional">
          <Textarea name="note" maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
        {state.error && (
          <Notice kind="error" title="The decision was not saved">
            <p>{state.error}</p>
          </Notice>
        )}
        <CardFooter>
          <Button
            type="submit"
            name="decision"
            value="approved"
            variant={wanted > 0 ? "outline" : "default"}
            disabled={pending || wanted > 0}
          >
            <Check aria-hidden />
            {pending ? "Saving" : `Approve version ${plan.version}`}
          </Button>
          <Button
            type="submit"
            name="decision"
            value="changes_requested"
            variant={wanted > 0 ? "default" : "outline"}
            disabled={pending}
          >
            <Send aria-hidden />
            Request changes
          </Button>
        </CardFooter>
        <p className="text-sm text-muted-foreground">
          {wanted > 0
            ? "To approve, change the sections marked as needing changes."
            : "Approving lets the thread start the work."}
        </p>
      </Card>
    </form>
  );
}
