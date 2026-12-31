"use client";

import type { ModelChoice as Chosen } from "@anvil/protocol";
import { Button } from "@anvil/ui/button";
import { Card, CardFooter, CardHeader } from "@anvil/ui/card";
import { Disclosure } from "@anvil/ui/disclosure";
import { Field, Textarea } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { QuoteButton } from "@anvil/ui/quote";
import { StatusBadge } from "@anvil/ui/status-badge";
import { ToggleGroup, ToggleGroupItem } from "@anvil/ui/toggle-group";
import { ArrowLeft, Check, Equal, Minus, Pencil, Play, Plus, Send, Workflow } from "lucide-react";
import { useActionState, useState, type ComponentProps } from "react";
import type { ComparedSection } from "@/lib/plans/compare";
import type { FlowPreview } from "@/lib/plans/run";
import { addQuote, reviewOf, useAwaited, useDraft, writeIn } from "../drafts";
import { ModelChoice, usable } from "../model-choice";
import { FlowToRun, versionToRun, type ChangedModels } from "./flow-to-run";
import { SectionBody } from "./section-body";
import { review, showFlow } from "./actions";

type Look = {
  word: string;
} & Pick<ComponentProps<typeof StatusBadge>, "icon" | "tone">;

const looks: Record<ComparedSection["status"], Look> = {
  same: { word: "Same", icon: Equal, tone: "closed" },
  changed: { word: "Changed", icon: Pencil },
  new: { word: "New", icon: Plus, tone: "problem" },
  removed: { word: "Removed", icon: Minus, tone: "closed" },
};

const field = (name: string) => () => document.querySelector<HTMLTextAreaElement>(`form textarea[name="${CSS.escape(name)}"]`);

type Remark = { sectionId: string; text: string };

type Props = {
  threadId: string;
  plan: { version: number; sha256: string };
  sections: ComparedSection[];
  // What wrote the plan, and does the work unless another one is chosen.
  choice: Chosen;
  noCredits: boolean;
  before: { version: number; askedBy: string; remarks: Remark[] } | null;
  // How the plan runs as a flow, in words. Null when its project has nowhere for a flow to work.
  flow: string | null;
};

export function ReviewForm({ threadId, plan, sections, choice, noCredits, before, flow }: Props) {
  // It is kept, because a quote can come from the page of the thread.
  const place = reviewOf(threadId, plan.version);
  const [note, setNote] = useDraft(place);
  const [state, action, pending] = useActionState(async (before: Awaited<ReturnType<typeof review>>, form: FormData) => {
    const result = await review(before, form);
    if (!result.error) setNote(() => "");
    return result;
  }, {});
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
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

  useAwaited(place, field("note"));

  // Into the comment of its section when that has one, and otherwise into the one on the whole plan.
  function quote(text: string, from: Element) {
    const id = from.getAttribute("data-section") ?? "";
    const commented = marks[id] === "change";
    if (commented) setComments((now) => ({ ...now, [id]: addQuote(text)(now[id] ?? "") }));
    else setNote(addQuote(text));
    writeIn(field(commented ? `comment:${id}` : "note"));
  }

  const current = sections.filter(({ status }) => status !== "removed");
  const marked = current.filter(({ id }) => marks[id]).length;
  const wanted = current.filter(({ id }) => marks[id] === "change").length;
  const preview = wanted === 0 ? shown : undefined;

  return (
    <form action={action} className="grid gap-3 *:min-w-0">
      <QuoteButton onQuote={quote} />
      <input type="hidden" name="thread_id" value={threadId} />
      <input type="hidden" name="plan_version" value={plan.version} />
      <input type="hidden" name="plan_sha256" value={plan.sha256} />
      {sections.map((section) => {
        const { id, title, status, previousId } = section;
        const { word, icon, tone } = looks[status];
        const removed = status === "removed";
        const mark = removed ? "" : (marks[id] ?? "");
        return (
          <Disclosure
            key={`${before?.version}:${removed}:${id}`}
            title={removed ? `${title} (from version ${before?.version})` : title}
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
                <blockquote key={text} className="border-l-2 border-tint-strong px-4 py-1 whitespace-pre-wrap wrap-anywhere">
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
                  value={comments[id] ?? ""}
                  onChange={(event) => setComments({ ...comments, [id]: event.target.value })}
                />
              </Field>
            )}
          </Disclosure>
        );
      })}
      <Card id="decision" tabIndex={-1} aria-label="Your decision" className="mt-3 scroll-mt-4">
        <CardHeader>
          <strong>
            {wanted > 0
              ? `${wanted} ${wanted === 1 ? "section needs" : "sections need"} changes`
              : `${marked} of ${current.length} sections marked`}
          </strong>
          <span className="text-sm text-muted-foreground">You decide on the whole version</span>
        </CardHeader>
        <Field label={wanted > 0 ? "Comment on the whole plan" : "Note or comment on the whole plan"} note="optional">
          <Textarea name="note" value={note} onChange={({ target: { value } }) => setNote(() => value)} />
        </Field>
        {wanted === 0 && (
          <div className="grid justify-items-start gap-1.5 text-sm font-medium">
            <span>Model for the work</span>
            <ModelChoice label="Model for the work" value={work} onChange={setWork} noCredits={noCredits} className="max-w-full bg-tint text-foreground" />
            <input type="hidden" name="model" value={JSON.stringify(usable(work, noCredits))} />
            {flow && <p className="font-normal text-muted-foreground">In a flow, small steps and the last check stay on Sonnet, unless you change them there.</p>}
          </div>
        )}
        {preview && (
          <>
            <FlowToRun flow={preview} work={usable(work, noCredits)} models={models} onChange={setModels} />
            <input type="hidden" name="flow" value={JSON.stringify({ name: preview.name, version: versionToRun(preview, models), models })} />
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
        {preview ? (
          <CardFooter>
            <Button type="submit" name="decision" value="flow" variant="primary" disabled={pending}>
              <Play aria-hidden />
              {pending ? "Starting" : "Approve and start the flow"}
            </Button>
            <Button disabled={pending} onClick={back}>
              <ArrowLeft aria-hidden />
              Back
            </Button>
          </CardFooter>
        ) : (
          <CardFooter>
            <Button
              type="submit"
              name="decision"
              value="approved"
              variant={wanted > 0 ? "soft" : "primary"}
              disabled={pending || wanted > 0}
            >
              <Check aria-hidden />
              {pending ? "Saving" : flow ? "Approve, run as a thread" : `Approve version ${plan.version}`}
            </Button>
            {flow && (
              <Button disabled={pending || opening || wanted > 0} onClick={() => void open()}>
                <Workflow aria-hidden />
                {opening ? "Loading the flow" : "Approve, run as a flow"}
              </Button>
            )}
            <Button
              type="submit"
              name="decision"
              value="changes_requested"
              variant={wanted > 0 ? "primary" : "soft"}
              disabled={pending}
            >
              <Send aria-hidden />
              Request changes
            </Button>
          </CardFooter>
        )}
        <div className="grid gap-1 text-sm text-muted-foreground">
          {wanted > 0 ? (
            <p>To approve, change the sections marked as needing changes.</p>
          ) : (
            <>
              <p>{flow ? "As a thread, this one does all the work." : "Approving lets the thread start the work."}</p>
              {flow && <p>As a flow, each step has a thread of its own. {flow}</p>}
            </>
          )}
        </div>
      </Card>
    </form>
  );
}
