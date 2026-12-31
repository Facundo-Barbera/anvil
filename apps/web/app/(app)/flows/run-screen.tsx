"use client";

import { Button } from "@anvil/ui/button";
import { Disclosure } from "@anvil/ui/disclosure";
import { EmptyState } from "@anvil/ui/empty-state";
import { Facts } from "@anvil/ui/facts";
import { Notice } from "@anvil/ui/notice";
import { PageHeader } from "@anvil/ui/page-header";
import { Pictures } from "@anvil/ui/pictures";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Step, StepGroup, Steps } from "@anvil/ui/steps";
import { ArrowLeft, Ban, Check, FileCheck, GitCommitHorizontal, GitPullRequest, MessagesSquare, Pencil } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { isOpen, type Step as RunStep } from "@/lib/recipes/steps";
import type { RunView } from "@/lib/recipes/view";
import { every, LOST_READ_MS } from "../ask";
import { AppLink, useGoing } from "../going";
import { useRuns } from "../run-store";
import { usd } from "../threads/format";
import { When } from "../threads/when";
import { Elapsed } from "./elapsed";
import { shownPictures } from "./files";
import { runLook, stepLook } from "./looks";
import { Asked, Question } from "./question";
import { Stale } from "./stale";

const OPEN_MS = 3_000;
const ENDED_MS = 60_000;

const outside = (href: string, icon: ReactNode, words: string) => (
  <a href={href} target="_blank" rel="noreferrer" className="target inline-flex items-center gap-1.5 [&_svg]:size-4">
    {icon}
    {words}
  </a>
);

function RunStepRow({ step, repository }: { step: RunStep; repository: string | null }) {
  const { state, threadId, planOf, pullRequest, commit, checks, answer, pictures } = step;
  const { icon, word, busy } = stepLook(state, step.waitsFor);
  const failed = checks.filter(({ conclusion }) => conclusion !== null && !["success", "neutral", "skipped"].includes(conclusion));
  const links = Boolean(threadId || planOf || pullRequest || (commit && repository) || checks.length);
  return (
    <Step
      icon={icon}
      busy={busy}
      quiet={state === "pending"}
      title={step.label}
      state={word}
      note={
        <>
          {step.startedAt && (
            <>
              , <Elapsed from={step.startedAt} to={step.endedAt} />
            </>
          )}
          {step.cost !== null && step.cost > 0 && `, about ${usd(step.cost)}`}
        </>
      }
    >
      {answer && (
        <p className="whitespace-pre-wrap">
          {answer.by === "you" ? "You" : answer.by} answered “{answer.choice}”{answer.note && `: ${answer.note}`}
        </p>
      )}
      {checks.length > 0 && <p>{failed.length ? `${failed.length} of ${checks.length} checks failed` : `${checks.length} ${checks.length === 1 ? "check" : "checks"} passed or skipped`}</p>}
      {links && (
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          {threadId && (
            <AppLink href={`/threads/${threadId}`} className="target inline-flex items-center gap-1.5">
              <MessagesSquare aria-hidden className="size-4" />
              Open thread
            </AppLink>
          )}
          {planOf && (
            <AppLink href={`/plans/${planOf}`} className="target inline-flex items-center gap-1.5">
              <FileCheck aria-hidden className="size-4" />
              Decide on its plan
            </AppLink>
          )}
          {pullRequest && outside(pullRequest.url, <GitPullRequest aria-hidden />, `Pull request #${pullRequest.number}`)}
          {commit && repository && outside(`https://github.com/${repository}/commit/${commit}`, <GitCommitHorizontal aria-hidden />, `Commit ${commit.slice(0, 7)}`)}
          {failed.map(({ name, url }) => url && <span key={name}>{outside(url, <Ban aria-hidden />, name)}</span>)}
        </div>
      )}
      {pictures.length > 0 && (
        <Disclosure title={`${pictures.length} ${pictures.length === 1 ? "picture" : "pictures"}`}>
          <Pictures label={`Pictures of ${step.label}`} items={shownPictures(pictures)} />
        </Disclosure>
      )}
    </Step>
  );
}

function Everything({ view }: { view: RunView }) {
  const open = isOpen(view);
  return (
    <>
      <section className="grid gap-3">
        <h2>Steps</h2>
        <Steps label="Steps">
          {view.steps.map((group) => (
            <StepGroup key={group[0].id} words={group.length > 1 ? `${group.length} at the same time` : undefined}>
              {group.map((step) => (
                <RunStepRow key={step.id} step={step} repository={view.repository} />
              ))}
            </StepGroup>
          ))}
        </Steps>
      </section>
      <section aria-label="About this run" className="text-sm">
        <Facts
          items={[
            { label: "Flow", value: view.flow },
            { label: "Project", value: view.projectName },
            { label: "Started by", value: view.by },
            { label: open ? "Going for" : "Took", value: <Elapsed from={view.createdAt} to={open ? null : view.updatedAt} /> },
            { label: "Cost", value: `${usd(view.cost)} estimated` },
          ]}
        />
      </section>
    </>
  );
}

export function RunScreen({ id }: { id: string }) {
  const { runs, views, stale, refused, load, cancel, setTab } = useRuns();
  const { go } = useGoing();
  const [answered, setAnswered] = useState<{ question: string; choice: string; error?: string }>();
  const [error, setError] = useState<string>();
  const view = views[id];
  const known = view ?? runs?.find((run) => run.id === id);
  const open = known ? isOpen(known) : false;
  const failed = stale[id] ?? false;

  useEffect(() => void load(id), [id, load]);
  // A run that ended is asked for as often as an open one until its steps are there.
  const pace = open || !view || failed ? OPEN_MS : ENDED_MS;
  useEffect(() => every(pace, () => load(id), LOST_READ_MS), [id, pace, load]);

  const back = (
    <Button asChild variant="ghost" className="-ml-2">
      <AppLink href="/flows">
        <ArrowLeft aria-hidden />
        Flows
      </AppLink>
    </Button>
  );

  if (refused[id]) {
    return (
      <>
        <PageHeader title={known?.title ?? "Flow"} back={back} />
        <Notice kind="error" title="The flow did not start">
          <p>{refused[id]}</p>
          <p>Nothing you wrote is lost.</p>
          <Button
            variant="primary"
            onClick={() => {
              setTab("start");
              go("/flows");
            }}
          >
            <Pencil aria-hidden />
            Change it
          </Button>
        </Notice>
      </>
    );
  }
  if (!known) {
    return (
      <>
        <PageHeader title="Flow" back={back} />
        {view === null ? (
          <EmptyState title="There is no flow here" description="The link may be incomplete, or the flow belongs to someone else." />
        ) : failed ? (
          <Stale empty onRetry={() => void load(id)} />
        ) : (
          <p role="status" className="text-sm text-muted-foreground">Loading the flow</p>
        )}
      </>
    );
  }

  const { icon, word } = runLook(known);
  return (
    <>
      <PageHeader
        title={known.title}
        back={back}
        actions={
          <>
            <span className="flex min-h-8 items-center gap-2 text-sm text-muted-foreground touch:min-h-11">
              <StatusBadge icon={icon} tone={word === "Needs you" ? "attention" : known.state === "failed" ? "problem" : "neutral"}>
                {word}
              </StatusBadge>
              <span>
                started <When at={known.createdAt} />
              </span>
            </span>
            {open && (
            <Button
              onClick={() => {
                setError(undefined);
                void cancel(id).then((result) => setError(result.error));
              }}
            >
              <Ban aria-hidden />
              Cancel flow
            </Button>
            )}
          </>
        }
      />
      {failed && <Stale empty={!view} onRetry={() => void load(id)} />}
      {error && <Notice kind="error" title="The flow was not canceled"><p>{error}</p></Notice>}
      {answered &&
        (answered.error ? (
          <Notice kind="error" title="Your answer was not saved"><p>{answered.error}</p></Notice>
        ) : (
          <p role="status" className="flex items-center gap-2 text-sm">
            <Check aria-hidden className="size-4 shrink-0" />
            You answered “{answered.choice}”
          </p>
        ))}
      {known.failure && (
        <Notice kind="error" title={known.failure.step ? `It failed at “${known.failure.step}”` : "It failed"}>
          <p className="whitespace-pre-wrap">{known.failure.reason}</p>
        </Notice>
      )}
      <Asked>{known.asked}</Asked>
      {known.asks.map((ask) => (
        <Question key={ask.wait} run={known} ask={ask} onAnswer={setAnswered} />
      ))}
      {view ? <Everything view={view} /> : !failed && <p role="status" className="text-sm text-muted-foreground">Loading the steps</p>}
    </>
  );
}
