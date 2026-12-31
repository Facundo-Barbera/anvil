"use client";

import { Button } from "@anvil/ui/button";
import { Card, CardFooter, CardHeader } from "@anvil/ui/card";
import { Field, Textarea } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { Check, Send, Workflow } from "lucide-react";
import { useActionState, useState } from "react";
import { addQuote, reviewOf, useAwaited, useDraft, useSectionTexts, writeIn } from "../drafts";
import { ModelChoice, usable } from "../model-choice";
import { PlanView, type PlanViewProps } from "./plan-view";
import { review } from "./actions";

const noteField = () => document.querySelector<HTMLTextAreaElement>('form textarea[name="note"]');

// What was written about sections, as the form sends it.
const written = (texts: Record<string, string>) =>
  Object.entries(texts).flatMap(([section_id, text]) => (text.trim() ? [{ section_id, text }] : []));

type Props = Omit<PlanViewProps, "flow"> & {
  threadId: string;
  plan: { version: number; sha256: string };
  noCredits: boolean;
  // How the plan runs as a flow, in words. Null when its project has nowhere for a flow to work.
  flow: string | null;
};

// The plan and one review of all of it: comments where they belong, answers, and one decision that sends everything.
export function ReviewForm({ threadId, plan, sections, choice, noCredits, before, remarks, flow }: Props) {
  // It is kept, because a quote can come from the page of the thread.
  const place = reviewOf(threadId, plan.version);
  const [note, setNote] = useDraft(place);
  const [comments, setComments] = useSectionTexts(place);
  const [answers, setAnswers] = useSectionTexts(`${place}:answers`);
  const [state, action, pending] = useActionState(async (last: Awaited<ReturnType<typeof review>>, form: FormData) => {
    const result = await review(last, form);
    if (!result.error) {
      setNote(() => "");
      setComments(() => ({}));
      setAnswers(() => ({}));
    }
    return result;
  }, {});
  const [work, setWork] = useState(choice);

  useAwaited(place, noteField);

  const without = (id: string) => (now: Record<string, string>) => Object.fromEntries(Object.entries(now).filter(([key]) => key !== id));
  const sent = { comments: written(comments), answers: written(answers) };
  const said = [
    ...(sent.comments.length ? [`${sent.comments.length} ${sent.comments.length === 1 ? "comment" : "comments"}`] : []),
    ...(sent.answers.length ? [`${sent.answers.length} changed ${sent.answers.length === 1 ? "answer" : "answers"}`] : []),
  ].join(" and ");

  return (
    <form action={action} className="grid gap-3 *:min-w-0">
      <input type="hidden" name="thread_id" value={threadId} />
      <input type="hidden" name="plan_version" value={plan.version} />
      <input type="hidden" name="plan_sha256" value={plan.sha256} />
      <input type="hidden" name="comments" value={JSON.stringify(sent.comments)} />
      <input type="hidden" name="answers" value={JSON.stringify(sent.answers)} />
      <PlanView
        key={before}
        sections={sections}
        before={before}
        remarks={remarks}
        choice={work}
        flow={flow !== null}
        writing={{
          texts: comments,
          write: (id, text) => setComments((now) => ({ ...now, [id]: text })),
          remove: (id) => setComments(without(id)),
          answers: { texts: answers, write: (id, text) => setAnswers(text === null ? without(id) : (now) => ({ ...now, [id]: text })) },
          onQuote: (text) => {
            setNote(addQuote(text));
            writeIn(noteField);
          },
        }}
      />
      <Card id="decision" tabIndex={-1} aria-label="Your review" className="mt-3 scroll-mt-4">
        <CardHeader>
          <strong>Your review of version {plan.version}</strong>
          <span className="text-sm text-muted-foreground">{said ? `${said} so far` : "No comments, and the recommended answers"}</span>
        </CardHeader>
        <Field label="Comment on the whole plan" note="optional">
          <Textarea name="note" value={note} onChange={({ target: { value } }) => setNote(() => value)} />
        </Field>
        <div className="grid justify-items-start gap-1.5 text-sm font-medium">
          <span>Model for the work</span>
          <ModelChoice label="Model for the work" value={work} onChange={setWork} noCredits={noCredits} className="max-w-full bg-tint text-foreground" />
          <input type="hidden" name="model" value={JSON.stringify(usable(work, noCredits))} />
          {flow && <p className="font-normal text-muted-foreground">In a flow, small steps and the last check stay on Sonnet.</p>}
        </div>
        {state.error && (
          <Notice kind="error" title="This did not go through">
            <p>{state.error}</p>
          </Notice>
        )}
        <CardFooter>
          <Button
            type="submit"
            name="decision"
            value="approved"
            variant="primary"
            disabled={pending}
          >
            <Check aria-hidden />
            {pending ? "Saving" : flow ? "Approve, run as a thread" : `Approve version ${plan.version}`}
          </Button>
          {flow && (
            <Button type="submit" name="decision" value="flow" disabled={pending}>
              <Workflow aria-hidden />
              Approve, run as a flow
            </Button>
          )}
          <Button
            type="submit"
            name="decision"
            value="changes_requested"
            disabled={pending}
          >
            <Send aria-hidden />
            Request changes
          </Button>
        </CardFooter>
        <div className="grid gap-1 text-sm text-muted-foreground">
          <p>{flow ? "As a thread, this one does all the work." : "Approving lets the thread start the work."}</p>
          {flow && <p>As a flow, each step has a thread of its own. {flow}</p>}
          <p>Your comments and answers go with either decision. After a request for changes the thread writes a new version.</p>
        </div>
      </Card>
    </form>
  );
}
