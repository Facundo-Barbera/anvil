"use client";

import { Disclosure } from "@anvil/ui/disclosure";
import { Facts } from "@anvil/ui/facts";
import { Notice } from "@anvil/ui/notice";
import { Pictures } from "@anvil/ui/pictures";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Check, CircleX, FileCheck, GitCommitHorizontal, GitPullRequest, MessagesSquare, Minus } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import type { Step } from "@/lib/recipes/steps";
import type { RunView } from "@/lib/recipes/view";
import { Elapsed } from "../elapsed";
import { FileGroup } from "../file-group";
import { AppLink } from "../going";
import { useRuns } from "../run-store";
import { usd } from "../threads/format";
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
const isBad = ({ conclusion }: Step["checks"][number]) => conclusion !== null && !["success", "neutral", "skipped"].includes(conclusion);

function Checks({ checks }: { checks: Step["checks"] }) {
  const bad = checks.filter(isBad);
  return (
    <Disclosure
      title={bad.length ? `${bad.length} of ${checks.length} checks failed` : `${checks.length} ${checks.length === 1 ? "check" : "checks"} passed or skipped`}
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
  const ask = view.asks.find(({ wait }) => wait === step.id);
  const { repository, failure } = view;
  const facts = [
    ...(startedAt ? [{ label: "Started", value: <When at={startedAt} /> }, { label: endedAt ? "Took" : "Going for", value: <Elapsed from={startedAt} to={endedAt} /> }] : []),
    ...(cost ? [{ label: "Cost", value: `${usd(cost)} estimated` }] : []),
    ...(answer ? [{ label: "Answer", value: `“${answer.choice}”, given by ${answer.by}` }] : []),
    ...(answer?.note ? [{ label: "Note", value: <span className="whitespace-pre-wrap">{answer.note}</span> }] : []),
  ];
  return (
    <>
      <div className="grid justify-items-start gap-2 pr-12">
        <h2 className="wrap-anywhere">{step.label}</h2>
        <StatusBadge icon={icon} busy={busy} tone={state === "yours" ? "attention" : state === "failed" ? "problem" : "neutral"}>
          {word}
        </StatusBadge>
      </div>
      {state === "failed" && failure && (
        <Notice kind="error" title={`It failed at “${step.label}”`}>
          <p className="whitespace-pre-wrap">{failure.reason}</p>
        </Notice>
      )}
      {unused[state] && <p className="text-muted-foreground">{unused[state]}</p>}
      {ask && (
        // It is already in a card here.
        <div className="*:rounded-none *:bg-transparent *:p-0 *:shadow-none">
          <Question run={view} ask={ask} onAnswer={onAnswer} />
        </div>
      )}
      {facts.length > 0 && <Facts items={facts} />}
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
