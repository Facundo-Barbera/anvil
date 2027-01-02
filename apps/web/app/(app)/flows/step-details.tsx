"use client";

import { Disclosure } from "@anvil/ui/disclosure";
import { Facts } from "@anvil/ui/facts";
import { Markdown } from "@anvil/ui/markdown";
import { Notice } from "@anvil/ui/notice";
import { Pictures } from "@anvil/ui/pictures";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Bot, Check, CircleHelp, CircleX, Cog, FileCheck, GitCommitHorizontal, GitPullRequest, MessageCircleQuestion, MessagesSquare, Minus, Repeat, TriangleAlert } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { checksInWords, isBad, type Step } from "@anvil/server/recipes/steps";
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

const verdicts: Record<string, string> = { success: "passed", neutral: "passed", skipped: "skipped", cancelled: "canceled", timed_out: "took too long", none: "never ran" };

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

const Said = ({ title, children }: { title: string; children: string }) => (
  <section aria-label={title} className="grid min-w-0 gap-1">
    <h3>{title}</h3>
    <Markdown>{children}</Markdown>
  </section>
);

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
  const { state, threadId, planOf, pullRequest, commit, checks, answer, startedAt, endedAt, cost, verdict, sentBack } = step;
  const { load } = useRuns();
  const pictures = inOrder(step.pictures);
  const { icon, word, busy } = stepLook(step);
  const ask = view.asks.find(({ wait }) => wait === step.wait);
  const { repository, failure } = view;
  const said = verdict && (verdict.feedback ?? verdict.summary);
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
        {verdict?.stalled && <StatusBadge icon={Repeat} tone="attention">Stalled</StatusBadge>}
        {verdict?.escalated && <StatusBadge icon={TriangleAlert} tone="attention">Escalated</StatusBadge>}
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
      {sentBack && <Said title="Why it runs again">{sentBack}</Said>}
      {said && <Said title="Feedback">{said}</Said>}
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
