import { askDatabase, type Direct } from "./direct.js";

// What there is to do until a machine works, in the order in which it happens. A thread has an EC2 machine, and a dev server
// can have a task on Fargate.
export const setupSteps = {
  ec2: ["request", "start", "boot", "worker", "connect", "code", "secrets", "environment", "dependencies", "services", "agent"],
  fargate: ["request", "container", "provision", "pull", "start", "worker", "connect", "secrets", "code", "dependencies", "server"],
} as const;

export type SetupPlace = keyof typeof setupSteps;
export type SetupStep = (typeof setupSteps)[SetupPlace][number];

// A step that did not begin yet is not stored. What is missing at the end was never reached.
export type SetupStepState = "running" | "done" | "skipped" | "failed";

// As the database gives it. See the migration setups.
export type StoredSetup = {
  // The version the thread was queued with, or the run of the dev server.
  version: number;
  attempt: number;
  machine: string | null;
  // The machine was off and starts again from its disk.
  again: boolean;
  expected: Partial<Record<SetupStep, number>>;
  beganAt: string;
  endedAt: string | null;
  steps: { step: SetupStep; state: SetupStepState; beganAt: string; endedAt: string | null; note: string | null }[];
};

const WITHIN = 10_000;
const TRIES = 5;
const LONGEST_NOTE = 400;

type Known = { state: SetupStepState; began: number; ended?: number; note?: string };
type Options = {
  // Takes the secrets out of a note.
  clean?: (text: string) => string;
  // What has to be stored before the first report.
  after?: Promise<unknown>;
};

// Tells the database how a start goes, without ever holding it up: nobody waits for an answer, and one that is lost is made
// good by the next. Without a key it says nothing, and neither once the start is over.
export function setupReports(direct: Direct | undefined, { clean = (text) => text, after }: Options = {}) {
  const known = new Map<SetupStep, Known>();
  let machine: string | null = null;
  let over = !direct;
  let unsent = false;
  let sending: Promise<void> | null = null;

  async function send({ key, ...database }: Direct) {
    await after;
    for (let failures = 0; unsent && failures < TRIES; ) {
      unsent = false;
      const now = Date.now();
      const steps = [...known].map(([step, { state, began, ended, note }]) => ({
        step,
        state,
        note: note ?? null,
        began: now - began,
        ended: ended === undefined ? null : now - ended,
      }));
      const args = { p_key: key, p_steps: steps, p_over: over, p_machine: machine };
      if (await askDatabase(database, "report_setup", args, WITHIN).then(({ ok }) => ok, () => false)) continue;
      unsent = true;
      failures++;
      await new Promise((resolve) => setTimeout(resolve, failures * 500));
    }
    sending = null;
  }

  function changed() {
    unsent = true;
    sending ??= send(direct!);
  }

  // What ended stays as it is.
  function set(step: SetupStep, { note, ...change }: Omit<Known, "began"> & { began?: number }) {
    const earlier = known.get(step);
    if (over || (earlier && earlier.state !== "running")) return;
    // Postgres refuses half of a character and NUL, and with them every later report, because each one has all steps.
    const said = note === undefined ? earlier?.note : clean(note).trim().slice(0, LONGEST_NOTE).toWellFormed().replaceAll("\0", "");
    known.set(step, { began: earlier?.began ?? change.ended ?? Date.now(), ...change, note: said });
    changed();
  }

  const end = (step: SetupStep, state: Exclude<SetupStepState, "running"> = "done", note?: string) => set(step, { state, note, ended: Date.now() });

  function finish() {
    if (over) return;
    over = true;
    changed();
  }

  return {
    set,
    begin: (step: SetupStep, note?: string) => set(step, { state: "running", note }),
    end,
    skip: (step: SetupStep, note: string) => end(step, "skipped", note),
    runsOn(name: string) {
      if (over || machine === name) return;
      machine = name;
      changed();
    },
    finish,
    // Whatever was going on did not work, and nothing follows it.
    fail(reason?: string) {
      for (const [step, { state }] of known) if (state === "running") end(step, "failed", reason);
      finish();
    },
    // One step failed on its own and has its reason. Whatever else was going on did not fail, but nothing follows it either.
    abandon(why: string) {
      for (const [step, { state }] of known) if (state === "running") end(step, "skipped", why);
      finish();
    },
    // Until everything arrived, or was given up. For a process that is about to end.
    sent: async () => void (await sending),
  };
}

export type SetupReports = ReturnType<typeof setupReports>;
