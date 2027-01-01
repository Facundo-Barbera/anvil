import { setupSteps, type SetupStep, type SetupStepState, type StoredSetup } from "@anvil/protocol";

const labels: Record<SetupStep, string> = {
  request: "Request the machine",
  container: "Make the container",
  provision: "Provision the task",
  pull: "Pull the image",
  start: "Start the instance",
  boot: "Boot it",
  worker: "Load the worker",
  connect: "Connect to anvil and the GitHub proxy",
  code: "Clone the repository",
  secrets: "Load the secrets",
  environment: "Restore the project image or template",
  dependencies: "Install the dependencies",
  services: "Start the services",
  agent: "Start the agent",
  server: "Start the dev server",
};
const onFargate: Partial<Record<SetupStep, string>> = { request: "Request the task", start: "Start the task" };

// What happens before the machine can say anything itself. Once it does, all of this is behind it.
const BEFORE: readonly SetupStep[] = ["request", "container", "provision", "pull", "start", "boot"];

export type ShownStep = {
  step: SetupStep;
  label: string;
  state: SetupStepState | "pending";
  beganAt: string | null;
  endedAt: string | null;
  // Why it failed or was not needed, or what there is to know about it.
  note: string | null;
  // Set while it runs and only earlier starts say how long that takes. Nothing is known about how far it really is.
  usualMs: number | null;
};

export type ShownSetup = {
  attempt: number;
  machine: string | null;
  state: "running" | "done" | "failed";
  beganAt: string;
  // Null while it goes on, and when nobody reported its end.
  endedAt: string | null;
  steps: ShownStep[];
};

// How the work ended although its machine never said that it was ready.
type End = { failed: boolean; reason: string; at: string };

const CUT_OFF = "The machine stopped before it was ready";

// `reason` is why it ended, for a step that failed without saying why itself.
function show({ machine, attempt, expected, beganAt, endedAt, steps: stored }: StoredSetup, ending: End | null, reason: string): ShownSetup {
  const place = machine === "fargate" ? "fargate" : "ec2";
  const known = new Map(stored.map((step) => [step.step, step]));
  const spoke = stored.find(({ step }) => !BEFORE.includes(step))?.beganAt;
  const steps = setupSteps[place].map((step): ShownStep => {
    const found = known.get(step);
    const shown = {
      step,
      label: (place === "fargate" && onFargate[step]) || labels[step],
      state: found?.state ?? ("pending" as const),
      beganAt: found?.beganAt ?? null,
      endedAt: found?.endedAt ?? null,
      note: found?.note || (found?.state === "failed" ? reason : null),
      usualMs: found?.state === "running" ? (expected[step] ?? null) : null,
    };
    if (!spoke || !BEFORE.includes(step) || (found && found.state !== "running")) return shown;
    return found ? { ...shown, state: "done", endedAt: spoke, usualMs: null } : { ...shown, state: "skipped", note: "Nothing was reported about it" };
  });
  const last = steps.at(-1)!;
  const isReady = () => last.state === "done" || last.state === "skipped";
  // A start that is over without being ready failed, also between two steps.
  const end = endedAt ? (isReady() ? null : { failed: true, reason, at: endedAt }) : ending;
  if (end) {
    const open = steps.filter(({ state }) => state === "running");
    const isNamed = endedAt && steps.some(({ state }) => state === "failed");
    if (!open.length && end.failed && !isNamed) open.push(...steps.filter(({ state }) => state === "pending").slice(0, 1));
    for (const step of end.failed ? open : steps.filter(({ state }) => state === "running" || state === "pending")) {
      Object.assign(step, { state: end.failed ? "failed" : "skipped", note: end.reason, endedAt: step.beganAt && end.at, usualMs: null });
    }
  }
  const over = Boolean(endedAt ?? end);
  return { attempt, machine, beganAt, endedAt: endedAt ?? (end?.failed ? end.at : null), state: !over ? "running" : isReady() ? "done" : "failed", steps };
}

export type Starting = {
  setup: StoredSetup | null;
  state: string;
  version: number;
  failure: { message: string } | null;
  updatedAt: string;
};

// The last start of the machine of a thread. The thread can end without a word of the machine, and then knows why.
export function setupOfThread({ setup, state, version, failure, updatedAt: at }: Starting) {
  if (!setup) return null;
  const turns = version - setup.version;
  const goesOn = (state === "queued" && turns === 0) || (state === "running" && turns === 1);
  const reason = ((): string => {
    if (turns <= 2 && state === "failed") return failure?.message || "The thread ended before the machine was ready";
    if (turns <= 2 && state === "canceled") return "The thread was canceled";
    return CUT_OFF;
  })();
  const isFailure = state === "queued" || (turns <= 2 && (state === "failed" || state === "canceled"));
  const end = isFailure ? { failed: true, reason, at } : { failed: false, reason: "Nothing was reported about it", at };
  return show(setup, goesOn ? null : end, reason);
}

// The last start of a dev server, which says itself when it is off.
export function setupOfServer(setup: StoredSetup, { state, updated_at }: { state: string | null; updated_at: string | null }) {
  const at = updated_at ?? setup.beganAt;
  const reason = ((): string => {
    if (state === "failed") return "The dev server failed before it was ready. What it said last has the reason";
    return state === "stopped" ? "It was stopped before it was ready" : CUT_OFF;
  })();
  // It can be ready although its last words were lost.
  if (state === "running") return show(setup, { failed: false, reason: "Nothing was reported about it", at }, reason);
  return show(setup, state === "failed" || state === "stopped" ? { failed: true, reason, at } : null, reason);
}

// The one that is going on, or the one that failed and is not followed by another yet.
const currentStep = ({ steps }: ShownSetup) =>
  steps.find(({ state }) => state === "running") ?? steps.findLast(({ state }) => state === "failed") ?? steps.find(({ state }) => state === "pending") ?? null;

// "Step 4 of 11: Load the worker"
export function whereIn(setup: ShownSetup) {
  const step = currentStep(setup);
  if (!step) return "All steps are over";
  return `Step ${setup.steps.indexOf(step) + 1} of ${setup.steps.length}${step.state === "failed" ? " failed" : ""}: ${step.label}`;
}

export const stepsOver = ({ steps }: ShownSetup) => steps.filter(({ state }) => state === "done" || state === "skipped" || state === "failed").length;
