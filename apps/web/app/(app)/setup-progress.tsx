"use client";

import { Disclosure } from "@anvil/ui/disclosure";
import { Progress, StepItem, StepList } from "@anvil/ui/progress";
import { Check, Circle, CircleSlash, LoaderCircle, OctagonX, TriangleAlert, type LucideIcon } from "lucide-react";
import { currentStep, stepsOver, type ShownSetup, type ShownStep } from "@/lib/setup";
import { Elapsed, useSecond } from "./elapsed";
import { duration } from "./threads/format";

const looks: Record<ShownStep["state"], [LucideIcon, string]> = {
  pending: [Circle, "Pending"],
  running: [LoaderCircle, "Running"],
  done: [Check, "Done"],
  skipped: [CircleSlash, "Skipped"],
  failed: [OctagonX, "Failed"],
};

// An estimate never fills the bar, because only the step itself says that it is done.
const MOST = 0.95;

function RunningBar({ step: { label, usualMs, beganAt } }: { step: ShownStep }) {
  const now = useSecond();
  if (usualMs === null || !beganAt) return <Progress label={label} valueText="Running, and nobody knows how far it is" />;
  const ms = Math.max(0, now * 1000 - Date.parse(beganAt));
  const words = `Estimated from earlier starts: usually ${duration(Math.max(1000, usualMs))}${ms > usualMs ? ", longer this time" : ""}`;
  return (
    <>
      <Progress label={label} valueText={words} value={Math.min(MOST, ms / Math.max(1, usualMs))} estimated />
      <p className="text-xs text-muted-foreground" suppressHydrationWarning>{words}</p>
    </>
  );
}

function Steps({ setup }: { setup: ShownSetup }) {
  return (
    <StepList label="Steps of the setup">
      {setup.steps.map((step) => {
        const { state, beganAt, endedAt, note } = step;
        const [icon, word] = looks[state];
        const reached = state !== "pending" || setup.state === "running";
        return (
          <StepItem
            key={step.step}
            icon={icon}
            label={step.label}
            state={reached ? word : "Not reached"}
            time={state !== "skipped" && beganAt && <Elapsed from={beganAt} to={endedAt} />}
            busy={state === "running"}
            quiet={state === "pending" || state === "skipped"}
          >
            {state === "running" && <RunningBar step={step} />}
            {note && <p className="text-xs whitespace-pre-wrap text-muted-foreground wrap-anywhere">{note}</p>}
          </StepItem>
        );
      })}
    </StepList>
  );
}

// "Step 4 of 11: Load the worker"
export function whereIn(setup: ShownSetup) {
  const step = currentStep(setup);
  if (!step) return "All steps are over";
  return `Step ${setup.steps.indexOf(step) + 1} of ${setup.steps.length}${step.state === "failed" ? " failed" : ""}: ${step.label}`;
}

// While it goes on, and between two attempts.
export function SetupProgress({ setup, again }: { setup: ShownSetup; again?: string }) {
  const over = stepsOver(setup);
  const count = `${over} of ${setup.steps.length} steps are over`;
  return (
    <section aria-label="Setup of the machine" className="grid gap-3 rounded-lg bg-card p-4 shadow-raised phone:p-3">
      <div className="grid gap-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
          <p role="status" className="font-medium wrap-anywhere">{whereIn(setup)}</p>
          <p className="text-muted-foreground">
            {[setup.machine, setup.attempt > 1 && `attempt ${setup.attempt}`].filter(Boolean).map((words) => `${words}, `)}
            <Elapsed from={setup.beganAt} to={setup.endedAt} />
          </p>
        </div>
        <Progress label="Setup" valueText={count} value={over / setup.steps.length} />
        <p className="text-xs text-muted-foreground">{count}</p>
      </div>
      <Steps setup={setup} />
      {again && <p className="text-sm">{again}</p>}
    </section>
  );
}

// What stays of it.
export function SetupSummary({ setup }: { setup: ShownSetup }) {
  const problems = setup.steps.filter(({ state }) => state === "failed");
  const failed = setup.state === "failed";
  const ready = setup.endedAt ? `Machine ready in ${duration(Math.max(0, Date.parse(setup.endedAt) - Date.parse(setup.beganAt)))}` : "Machine ready, its steps were not all reported";
  const Icon = failed ? OctagonX : problems.length ? TriangleAlert : Check;
  const where = problems.at(-1)?.label;
  return (
    <section aria-label="Setup of the machine" className="text-sm">
      <Disclosure
        title={failed ? `Setup failed${where ? `: ${where}` : ""}` : `${ready}${problems.length ? `, ${problems.length === 1 ? `but one step failed: ${where}` : `but ${problems.length} steps failed`}` : ""}`}
        badge={<Icon aria-hidden className="size-3.5 shrink-0" />}
        defaultOpen={failed}
      >
        <Steps setup={setup} />
      </Disclosure>
    </section>
  );
}
