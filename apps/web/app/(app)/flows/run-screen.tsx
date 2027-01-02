"use client";

import { Beside } from "@anvil/ui/beside";
import { Button } from "@anvil/ui/button";
import { CodeView } from "@anvil/ui/code-view";
import { EmptyState } from "@anvil/ui/empty-state";
import { Facts } from "@anvil/ui/facts";
import { Graph } from "@anvil/ui/graph";
import { Notice } from "@anvil/ui/notice";
import { PageHeader } from "@anvil/ui/page-header";
import { StatusBadge } from "@anvil/ui/status-badge";
import { ToggleGroup, ToggleGroupItem } from "@anvil/ui/toggle-group";
import { ArrowLeft, Ban, Check, Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import { isOpen, type Step } from "@anvil/server/recipes/steps";
import type { RunView } from "@/lib/recipes/view";
import { every } from "../ask";
import { Elapsed } from "../elapsed";
import { AppLink, useGoing } from "../going";
import { useLook } from "../look";
import { useRuns } from "../run-store";
import { usd } from "../threads/format";
import { When } from "../threads/when";
import { runLook, stepLook } from "./looks";
import { Asked } from "./question";
import { RunCost } from "./run-cost";
import { Stale } from "../stale";
import { Loaded, useLoaded, type Script } from "./script";
import { StepDetails } from "./step-details";

// What it cost so far grows without any other change.
const COST_MS = 60_000;

// Where the details stand next to the graph, as beside.tsx has it.
const besideFits = () => matchMedia("(width >= 80rem)").matches;

// A step that was still to come can get the number of another round before it starts, and stays chosen.
const plain = (id: string) => id.replace(/-\d+$/, "");
const stepIn = (steps: Step[], id: string) => steps.find((step) => step.id === id) ?? steps.findLast((step) => plain(step.id) === plain(id));

type Answered = { choice: string; error?: string };

const Answer = ({ choice, error }: Answered) =>
  error ? (
    <Notice kind="error" title="Your answer was not saved">
      <p>{error}</p>
    </Notice>
  ) : (
    <p role="status" className="flex items-center gap-2 pr-12">
      <Check aria-hidden className="size-4 shrink-0" />
      You answered “{choice}”
    </p>
  );

function Everything({ view }: { view: RunView }) {
  const { layer, show, hide } = useGoing();
  const [tab, setTab] = useState<"steps" | "code">("steps");
  const [picked, setPicked] = useState<string>();
  const [answered, setAnswered] = useState<Answered>();
  const { steps, lines } = view;
  // The exact version it runs, asked for when somebody wants to read it. It never changes, so once is enough.
  const code = useLoaded<Script>(tab === "code" && `/api/recipes/${encodeURIComponent(view.id)}/source`);
  const urgent = steps.find(({ state }) => state === "failed") ?? steps.find(({ state }) => state === "yours");
  // Until the person chooses, it follows the run: what needs somebody, then what goes on, then what came last.
  const kept = picked === undefined ? undefined : stepIn(steps, picked);
  if (kept && kept.id !== picked) setPicked(kept.id);
  const chosen =
    kept ||
    urgent ||
    steps.find(({ state }) => state === "stuck") ||
    steps.find(({ state }) => ["running", "starting", "waiting", "bot"].includes(state)) ||
    steps.findLast(({ state }) => state === "done") ||
    steps[0];
  // The sheet of a phone is open from the start only for what needs somebody. Later it opens only when a node is pressed,
  // so that it never comes up under a finger.
  const [sheet, setSheet] = useState(Boolean(urgent));
  // Next to the graph nothing is under a finger, so there what needs somebody opens them by itself, until they are closed.
  const [closed, setClosed] = useState<string>();
  const shown = sheet || layer === "details";
  const beside = shown || answered !== undefined || (urgent !== undefined && urgent.id !== closed);
  const open = isOpen(view);

  return (
    <Beside
      label="Details of the step"
      open={shown}
      openBeside={beside}
      onClose={() => {
        if (!beside) return;
        setSheet(false);
        setAnswered(undefined);
        setClosed(urgent?.id);
        // The button that closed them is gone, so the focus goes back to the step.
        document.querySelector<HTMLElement>("[data-node][aria-pressed=true]")?.focus({ preventScroll: true });
        if (layer === "details") hide();
      }}
      aside={
        tab === "steps" && (
          <>
            {answered && <Answer {...answered} />}
            {chosen && <StepDetails key={chosen.id} step={chosen} view={view} onAnswer={setAnswered} />}
          </>
        )
      }
    >
      <section data-wide className="grid gap-3 *:min-w-0">
        {view.stored ? (
          <ToggleGroup type="single" aria-label="Show" value={tab} onValueChange={(next: "steps" | "code" | "") => next && setTab(next)}>
            <ToggleGroupItem value="steps">Steps</ToggleGroupItem>
            <ToggleGroupItem value="code">Code</ToggleGroupItem>
          </ToggleGroup>
        ) : (
          <h2>Steps</h2>
        )}
        {tab === "code" ? (
          <Loaded {...code} what="the code">{(script) => <CodeView {...script} language="js" />}</Loaded>
        ) : (
          <Graph
            label="Steps"
            lines={lines}
            chosen={chosen?.id}
            onChoose={(id) => {
              setPicked(id);
              setAnswered(undefined);
              setSheet(besideFits());
              if (!besideFits()) show("details");
            }}
            nodes={steps.map((step) => {
              const { id, label, kind, model, summary, state, startedAt, endedAt, cost, repeats } = step;
              const { icon, word, busy } = stepLook(step);
              return {
                id, kind, model, summary, icon, busy, repeats,
                name: label,
                state: word,
                quiet: state === "pending" || state === "skipped",
                strong: state === "failed" || state === "stuck" || state === "yours",
                time: startedAt && <Elapsed from={startedAt} to={endedAt} />,
                cost: cost?.machine_usd ? usd(cost.machine_usd) : null,
              };
            })}
          />
        )}
      </section>
      <section aria-label="About this run" className="text-sm">
        <Facts
          items={[
            { label: "Flow", value: view.flow },
            { label: "Project", value: view.projectName },
            { label: "Started by", value: view.by },
            { label: open ? "Going for" : "Took", value: <Elapsed from={view.createdAt} to={open ? null : view.updatedAt} /> },
          ]}
        />
      </section>
      {view.cost && <RunCost cost={view.cost} />}
    </Beside>
  );
}

export function RunScreen({ id }: { id: string }) {
  const { runs, views, stale, refused, load, cancel, setTab } = useRuns();
  const { go } = useGoing();
  const [error, setError] = useState<string>();
  const view = views[id];
  const known = view ?? runs?.find((run) => run.id === id);
  const open = known ? isOpen(known) : false;
  const failed = stale[id] ?? false;

  useEffect(() => void load(id), [id, load]);
  useLook({
    ask: () => ({ run: id }),
    hear: (look, asked) => {
      if (!look || (asked.marks && asked.run === id && (view === undefined || failed || (look.run ?? null) !== (view?.mark ?? null)))) void load(id);
    },
  });
  useEffect(() => (open ? every(COST_MS, () => load(id)) : undefined), [id, open, load]);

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

  const { icon, word, busy } = runLook(known);
  return (
    <>
      <PageHeader
        title={known.title}
        back={back}
        actions={
          <>
            <span className="flex min-h-8 items-center gap-2 text-sm text-muted-foreground touch:min-h-11">
              <StatusBadge icon={icon} busy={busy} tone={["Needs you", "Stuck", "No progress"].includes(word) ? "attention" : known.state === "failed" ? "problem" : "neutral"}>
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
      {known.failure && view && !view.steps.some(({ state }) => state === "failed") && (
        <Notice kind="error" title={known.failure.step ? `It failed at “${known.failure.step}”` : "It failed"}>
          <p className="whitespace-pre-wrap">{known.failure.reason}</p>
        </Notice>
      )}
      {open && known.heldUp && (
        <Notice kind="warning" title={`Could not go on: ${known.heldUp.reason} at ${new Date(known.heldUp.at).toISOString().slice(11, 16)} UTC`}>
          <p>It tries again by itself.</p>
        </Notice>
      )}
      {open && known.stalledSince && (
        <Notice kind="warning" title={<>No progress for <Elapsed from={known.stalledSince} /></>}>
          <p>Nothing new happened in this time. Nothing was stopped, and it goes on by itself if it can.</p>
        </Notice>
      )}
      <Asked>{known.asked}</Asked>
      {view ? <Everything view={view} /> : !failed && <p data-wide role="status" className="text-sm text-muted-foreground">Loading the steps</p>}
    </>
  );
}
