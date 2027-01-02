"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Card } from "@anvil/ui/card";
import { Disclosure } from "@anvil/ui/disclosure";
import { Textarea } from "@anvil/ui/components/ui/textarea";
import { Field } from "@anvil/ui/field";
import { Markdown } from "@anvil/ui/markdown";
import { Pictures } from "@anvil/ui/pictures";
import { Bot, GitPullRequest, Pencil, Send, Workflow } from "lucide-react";
import { useState, type ReactNode } from "react";
import { forYou } from "@anvil/server/recipes/steps";
import type { Ask, RunSummary } from "@/lib/recipes/view";
import { useDraft } from "../drafts";
import { FileGroup } from "../file-group";
import { AppLink } from "../going";
import { useRuns } from "../run-store";
import { When } from "../threads/when";
import { Changes } from "./changes";
import { inOrder, withWords } from "./files";

const LONG = 400;

const capital = (text: string) => `${text[0].toUpperCase()}${text.slice(1)}`;

// The addresses and commits of a question are for bots. The buttons below lead to the same places.
export const plainAsk = (ask: string) =>
  ask.replace(/https:\/\/github\.com\/\S+\/pull\/(\d+)/g, "pull request #$1").replace(/\b([0-9a-f]{12})[0-9a-f]{28}\b/g, "$1");

export function Asked({ children }: { children: string }) {
  const text = <p className="whitespace-pre-wrap wrap-anywhere">{children}</p>;
  return children.length > LONG ? (
    <Disclosure title="What was asked">{text}</Disclosure>
  ) : (
    <section aria-label="What was asked" className="grid gap-1">
      <h3 className="text-sm text-muted-foreground">What was asked</h3>
      {text}
    </section>
  );
}

type Props = {
  run: RunSummary;
  ask: Ask;
  // Where it stands among the others, and a way to its run. The page of the run needs neither.
  place?: ReactNode;
  onAnswer: (answered: { question: string; choice: string; error?: string }) => void;
};

// What an open wait asks, with everything there is to decide it, and a button for each answer.
export function Question({ run, ask, place, onAnswer }: Props) {
  const { answer, load, refresh } = useRuns();
  const { wait, choices, noteFor, pullRequest, commit, said, shownSha256 } = ask;
  const [noting, setNoting] = useState<string | null>(null);
  const [note, setNote] = useDraft(`answer ${run.id} ${wait}`);
  const pictures = inOrder(ask.pictures);
  const question = plainAsk(ask.ask);
  const yours = forYou(ask);

  async function give(choice: string, written?: string) {
    const answered = { question, choice: capital(choice) };
    onAnswer(answered);
    const { error } = await answer(run.id, { wait, choice, note: written, shown: shownSha256 ?? undefined });
    if (error) return onAnswer({ ...answered, error });
    setNote(() => "");
  }

  return (
    <Card aria-label={question}>
      <div className="grid gap-1">
        <h2 tabIndex={-1} data-question className="text-title text-balance wrap-anywhere">
          {question}
        </h2>
        <p className="text-sm text-muted-foreground">
          {run.flow}, {run.projectName}
          {run.by !== "you" && `, started by ${run.by}`}, asked <When at={ask.since} />
          {place && <>. {place}</>}
        </p>
        {!yours && (
          <p className="flex items-start gap-2 text-sm">
            <Bot aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 wrap-anywhere">Waiting for {ask.waitsFor}. You can answer it too, and the first answer counts.</span>
          </p>
        )}
      </div>
      {place && <Asked>{run.asked}</Asked>}
      {pictures.length > 0 && (
        // The list of runs shows a question with its place, and the page of the run without.
        <FileGroup name={`question ${run.id} ${wait}`} files={pictures} renew={() => (place ? refresh() : load(run.id))}>
          <Pictures label="Pictures" items={withWords(pictures)} />
        </FileGroup>
      )}
      {commit && <Changes key={commit} run={run.id} commit={commit} />}
      {said && (
        <Disclosure title="What the thread said">
          <Markdown>{said}</Markdown>
        </Disclosure>
      )}
      {(pullRequest || place) && (
        <div className="flex flex-wrap gap-2">
          {pullRequest && (
            <Button variant="ghost" render={<a href={pullRequest.url} target="_blank" rel="noreferrer" />}>
              <GitPullRequest aria-hidden />
              Pull request #{pullRequest.number}
            </Button>
          )}
          {place && (
            <Button variant="ghost" render={<AppLink href={`/flows/${run.id}`} />}>
              <Workflow aria-hidden />
              See the whole flow
            </Button>
          )}
        </div>
      )}
      <div role="group" aria-label="Your answer" data-agent-confirm="Answers for you, and the flow goes on" className="flex flex-wrap gap-2 border-t pt-4">
        {choices.map((choice, index) =>
          noteFor.includes(choice) ? (
            <Button variant="secondary" key={choice} aria-expanded={noting === choice} onClick={() => setNoting(noting === choice ? null : choice)}>
              <Pencil aria-hidden />
              {capital(choice)}
            </Button>
          ) : (
            <Button key={choice} variant={yours && index === 0 && !noting ? "default" : "secondary"} onClick={() => void give(choice)}>
              {capital(choice)}
            </Button>
          ),
        )}
      </div>
      {noting && (
        <form
          data-agent-confirm="Answers for you, and the flow goes on"
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void give(noting, note.trim());
          }}
        >
          <Field label="What should change?">
            <Textarea autoFocus required value={note} onChange={(event) => setNote(() => event.target.value)} />
          </Field>
          <Button type="submit" disabled={!note.trim()} className="justify-self-start">
            <Send aria-hidden />
            Send it back
          </Button>
        </form>
      )}
    </Card>
  );
}
