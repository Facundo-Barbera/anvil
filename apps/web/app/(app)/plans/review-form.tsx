"use client";

import type { AgentModel, ModelChoice as Chosen } from "@anvil/protocol";
import { Button } from "@anvil/ui/components/ui/button";
import { Card, CardFooter, CardHeader } from "@anvil/ui/card";
import { Textarea } from "@anvil/ui/components/ui/textarea";
import { Field } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { ArrowLeft, Check, Play, Send, Workflow } from "lucide-react";
import { useActionState, useState } from "react";
import type { FlowPreview } from "@anvil/server/plans/run";
import { addQuote, reviewOf, useAwaited, useDraft, useSectionTexts, writeIn } from "../drafts";
import { ModelChoice, usable } from "../model-choice";
import { FlowToRun, versionToRun, type ChangedModels } from "./flow-to-run";
import { PlanView, type PlanViewProps } from "./plan-view";
import { review, showFlow } from "./actions";

const noteField = () => document.querySelector<HTMLTextAreaElement>('form textarea[name="note"]');

// What was written about sections, as the form sends it.
const written = (texts: Record<string, string>) =>
  Object.entries(texts).flatMap(([section_id, text]) => (text.trim() ? [{ section_id, text }] : []));

type Props = Omit<PlanViewProps, "flow" | "choice"> & {
  choice: Chosen;
  threadId: string;
  plan: { version: number; sha256: string };
  noCredits: boolean;
  // The models that OpenCode has for the account of the thread.
  offered: AgentModel[];
  // How the plan runs as a flow, in words. Null when its project has nowhere for a flow to work.
  flow: string | null;
};

// The plan and one review of all of it: comments where they belong, answers, and one decision that sends everything.
export function ReviewForm({ threadId, plan, sections, choice, noCredits, offered, before, remarks, flow }: Props) {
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
  const [shown, setShown] = useState<FlowPreview>();
  const [models, setModels] = useState<ChangedModels>({});
  const [opening, setOpening] = useState(false);
  const [refused, setRefused] = useState<string>();

  // It is asked for every time, so that it is the recipe as it is now.
  async function open() {
    setOpening(true);
    setRefused(undefined);
    const result = await showFlow(threadId, plan.version).catch(() => ({ error: "anvil could not be reached. Try again." }));
    if ("error" in result) setRefused(result.error);
    else setShown(result.flow);
    setOpening(false);
  }

  function back() {
    setShown(undefined);
    document.getElementById("decision")?.focus();
  }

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
      <Card id="decision" data-agent-confirm="Decides about the plan" tabIndex={-1} aria-label="Your review" className="mt-3 scroll-mt-4">
        <CardHeader>
          <strong>Your review of version {plan.version}</strong>
          <span className="text-sm text-muted-foreground">{said ? `${said} so far` : "No comments, and the recommended answers"}</span>
        </CardHeader>
        <Field label="Comment on the whole plan" note="optional">
          <Textarea name="note" value={note} onChange={({ target: { value } }) => setNote(() => value)} />
        </Field>
        <div className="grid justify-items-start gap-1.5 text-sm font-medium">
          <span>Model for the work</span>
          <ModelChoice label="Model for the work" value={work} onChange={setWork} noCredits={noCredits} offered={offered} className="max-w-full bg-muted text-foreground" />
          <input type="hidden" name="model" value={JSON.stringify(usable(work, noCredits))} />
          {flow && choice.agent === "claude" && <p className="font-normal text-muted-foreground">In a flow, small steps and the last check stay on Sonnet, unless you change them there.</p>}
        </div>
        {shown && (
          <>
            <FlowToRun flow={shown} work={usable(work, noCredits)} offered={offered} models={models} onChange={setModels} />
            <input type="hidden" name="flow" value={JSON.stringify({ name: shown.name, version: versionToRun(shown, models), models })} />
          </>
        )}
        {refused && (
          <Notice kind="error" title="The flow could not be shown">
            <p>{refused}</p>
          </Notice>
        )}
        {state.error && (
          <Notice kind="error" title="This did not go through">
            <p>{state.error}</p>
          </Notice>
        )}
        {shown ? (
          <CardFooter>
            <Button type="submit" name="decision" value="flow" disabled={pending}>
              <Play aria-hidden />
              {pending ? "Starting" : "Approve and start the flow"}
            </Button>
            <Button variant="secondary" disabled={pending} onClick={back}>
              <ArrowLeft aria-hidden />
              Back
            </Button>
          </CardFooter>
        ) : (
          <CardFooter>
            <Button type="submit" name="decision" value="approved" disabled={pending}>
              <Check aria-hidden />
              {pending ? "Saving" : flow ? "Approve, run as a thread" : `Approve version ${plan.version}`}
            </Button>
            {flow && (
              <Button variant="secondary" disabled={pending || opening} onClick={() => void open()}>
                <Workflow aria-hidden />
                {opening ? "Loading the flow" : "Approve, run as a flow"}
              </Button>
            )}
            <Button variant="secondary" type="submit" name="decision" value="changes_requested" disabled={pending}>
              <Send aria-hidden />
              Request changes
            </Button>
          </CardFooter>
        )}
        <div className="grid gap-1 text-sm text-muted-foreground">
          <p>{flow ? "As a thread, this one does all the work." : "Approving lets the thread start the work."}</p>
          {flow && <p>As a flow, each step has a thread of its own. {flow}</p>}
          <p>Your comments and answers go with either decision. After a request for changes the thread writes a new version.</p>
        </div>
      </Card>
    </form>
  );
}
