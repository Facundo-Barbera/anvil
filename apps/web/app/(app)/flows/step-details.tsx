"use client";

import { Disclosure } from "@anvil/ui/disclosure";
import { Facts } from "@anvil/ui/facts";
import { Markdown } from "@anvil/ui/markdown";
import { Notice } from "@anvil/ui/notice";
import { Pictures } from "@anvil/ui/pictures";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Bot, Check, CircleHelp, CircleX, Cog, FileCheck, GitCommitHorizontal, GitPullRequest, MessageCircleQuestion, MessagesSquare, Minus, Repeat, TriangleAlert, Undo2 } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { checksInWords, isBad, type Step, type StepRound } from "@anvil/server/recipes/steps";
import type { RunView } from "@/lib/recipes/view";
import { Elapsed } from "../elapsed";
import { FileGroup } from "../file-group";
import { AppLink } from "../going";
import { useRuns } from "../run-store";
import { modelUsd, usd } from "../threads/format";
import { When } from "../threads/when";
import { inOrder, withWords } from "./files";
import { stepLook } from "./looks";
import { Question } from "./question";

const outside = (href: string, icon: ReactNode, words: string) => (
  <a href={href} target="_blank" rel="noreferrer" className="target inline-flex items-center gap-1.5 [&_svg]:size-4 [&_svg]:shrink-0">
    {icon}
    {words}
  </a>
);

const verdicts: Record<string, string> = { success: "passed", neutral: "passed", skipped: "skipped", cancelled: "canceled", timed_out: "took too long" };

function Checks({ checks }: { checks: Step["checks"] }) {
  const bad = checks.filter(isBad);
  return (
    <Disclosure
      title={checksInWords(checks)}
      defaultOpen={bad.length > 0}
    >
      <ul className="grid gap-1">
        {[...bad, ...checks.filter((check) => !isBad(check))].map((check) => {
          const { name, conclusion, url } = check;
          const icon = isBad(check) ? <CircleX aria-hidden /> : conclusion === "skipped" ? <Minus aria-hidden /> : <Check aria-hidden />;
          const words = `${name}: ${verdicts[conclusion ?? ""] ?? (isBad(check) ? "failed" : "no result")}`;
          return (
            <li key={`${name} ${url}`} className="wrap-anywhere">
              {url ? outside(url, icon, words) : <span className="inline-flex items-center gap-1.5 [&_svg]:size-4">{icon}{words}</span>}
            </li>
          );
        })}
      </ul>
    </Disclosure>
  );
}

// What the review said wins over how the step ended, because a review that sends the work back is done as well.
function roundLook({ passed, state, unverified }: StepRound, waitsFor: string | null) {
  if (passed === null || state !== "done") return stepLook(state, waitsFor);
  if (unverified) return { icon: CircleHelp, word: "Could not check" };
  return passed ? { icon: Check, word: "Passed" } : { icon: Undo2, word: "Did not pass" };
}

function Rounds({ rounds, waitsFor }: { rounds: StepRound[]; waitsFor: string | null }) {
  return (
    <section aria-label="Rounds" className="grid gap-2">
      <h3>Rounds</h3>
      <ol className="grid divide-y rounded-lg border">
        {rounds.map((entry) => {
          const { round, state, threadId, feedback, summary, stalled, escalated, startedAt, endedAt } = entry;
          const { icon, word, busy } = roundLook(entry, waitsFor);
          const said = feedback ?? summary;
          return (
            <li key={round} className="grid min-w-0 gap-2 px-3 py-2">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <h4>Round {round}</h4>
                <StatusBadge icon={icon} busy={busy} tone={state === "failed" ? "problem" : "neutral"}>{word}</StatusBadge>
                {stalled && <StatusBadge icon={Repeat} tone="attention">Stalled</StatusBadge>}
                {escalated && <StatusBadge icon={TriangleAlert} tone="attention">Escalated</StatusBadge>}
                {startedAt && <span className="text-sm text-muted-foreground"><Elapsed from={startedAt} to={endedAt} /></span>}
              </div>
              {said && (
                <div className="grid min-w-0 gap-1">
                  <p className="text-sm text-muted-foreground">Feedback</p>
                  <Markdown>{said}</Markdown>
                </div>
              )}
              {threadId && (
                <AppLink href={`/threads/${threadId}`} aria-label={`Open thread of round ${round}`} className="target inline-flex items-center gap-1.5 justify-self-start">
                  <MessagesSquare aria-hidden className="size-4" />
                  Open thread
                </AppLink>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const kinds = {
  agent: { icon: Bot, word: "Agent" },
  automation: { icon: Cog, word: "Automation" },
  decision: { icon: MessageCircleQuestion, word: "Decision" },
  unknown: { icon: CircleHelp, word: "Known when it starts" },
};

const unused: Partial<Record<Step["state"], string>> = {
  pending: "This step starts when the ones before it are done.",
  skipped: "The flow ended without this step.",
};

// Everything there is to know about one step of a run.
export function StepDetails({ step, view, onAnswer }: { step: Step; view: RunView; onAnswer: ComponentProps<typeof Question>["onAnswer"] }) {
  const { state, threadId, planOf, pullRequest, commit, checks, answer, startedAt, endedAt, cost } = step;
  const { load } = useRuns();
  const pictures = inOrder(step.pictures);
  const { icon, word, busy } = stepLook(state, step.waitsFor);
  const ask = view.asks.find(({ wait }) => wait === step.wait);
  const { repository, failure } = view;
  const { icon: KindIcon, word: type } = kinds[step.kind ?? "unknown"];
  const facts = [
    { label: "Type", value: <span className="flex items-baseline gap-1.5"><KindIcon aria-hidden className="size-4 shrink-0 self-center" />{type}</span> },
    ...(step.model ? [{ label: "Model", value: step.model }] : []),
    ...(startedAt ? [{ label: "Started", value: <When at={startedAt} /> }, { label: endedAt ? "Took" : "Going for", value: <Elapsed from={startedAt} to={endedAt} /> }] : []),
    ...(cost?.calls ? [{ label: "Model use", value: `${modelUsd(cost.model_usd, cost.less_exact)} at API prices, estimated` }] : []),
    ...(cost?.machine_usd ? [{ label: "Machines", value: `${usd(cost.machine_usd)} estimated` }] : []),
    ...(answer ? [{ label: "Answer", value: `“${answer.choice}”, given by ${answer.by}` }] : []),
    // The answer, the failure and why it is stuck are already said in full.
    ...(step.summary && !answer && state !== "stuck" && !(state === "failed" && failure) ? [{ label: "Result", value: step.summary }] : []),
    ...(commit ? [{ label: "Commit", value: commit }] : []),
    ...(answer?.note ? [{ label: "Note", value: <span className="whitespace-pre-wrap">{answer.note}</span> }] : []),
  ];
  return (
    <>
      <div className="grid justify-items-start gap-2 pr-12">
        <h2 className="wrap-anywhere">{step.label}</h2>
        <StatusBadge icon={icon} busy={busy} tone={state === "yours" || state === "stuck" ? "attention" : state === "failed" ? "problem" : "neutral"}>
          {word}
        </StatusBadge>
      </div>
      {state === "failed" && failure && (
        <Notice kind="error" title={`It failed at “${step.label}”`}>
          <p className="whitespace-pre-wrap">{failure.reason}</p>
        </Notice>
      )}
      {state === "stuck" && (
        <Notice kind="warning" title="GitHub has nothing on its way for this step">
          <p>{step.summary}</p>
          <p>anvil keeps looking, and the flow goes on by itself if that changes.</p>
        </Notice>
      )}
      {unused[state] && <p className="text-muted-foreground">{unused[state]}</p>}
      {ask && (
        // It is already in a card here.
        <div className="*:rounded-none *:bg-transparent *:p-0 *:shadow-none">
          <Question run={view} ask={ask} onAnswer={onAnswer} />
        </div>
      )}
      <Facts items={facts} />
      {(threadId || planOf || pullRequest || (commit && repository)) && (
        <div className="grid justify-items-start gap-2 touch:gap-0">
          {planOf && (
            <AppLink href={`/plans/${planOf}`} className="target inline-flex items-center gap-1.5">
              <FileCheck aria-hidden className="size-4" />
              Decide on its plan
            </AppLink>
          )}
          {threadId && (
            <AppLink href={`/threads/${threadId}`} className="target inline-flex items-center gap-1.5">
              <MessagesSquare aria-hidden className="size-4" />
              Open thread
            </AppLink>
          )}
          {pullRequest && outside(pullRequest.url, <GitPullRequest aria-hidden />, `Pull request #${pullRequest.number}`)}
          {commit && repository && outside(`https://github.com/${repository}/commit/${commit}`, <GitCommitHorizontal aria-hidden />, `Commit ${commit.slice(0, 7)}`)}
        </div>
      )}
      {step.rounds?.length ? <Rounds rounds={step.rounds} waitsFor={step.waitsFor} /> : null}
      {checks.length > 0 && <Checks checks={checks} />}
      {pictures.length > 0 && (
        <Disclosure title={`${pictures.length} ${pictures.length === 1 ? "picture" : "pictures"}`} defaultOpen>
          <FileGroup name={`step ${view.id} ${step.id}`} files={pictures} renew={() => load(view.id)}>
            <Pictures label={`Pictures of ${step.label}`} items={withWords(pictures)} />
          </FileGroup>
        </Disclosure>
      )}
    </>
  );
}
