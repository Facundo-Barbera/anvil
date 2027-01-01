// The checks of Verify by the job that runs them, and which of them this run has to do: those named in CHECKS, or all of
// them without names. Checks that share a machine keep a name each, and only what was asked for uses it.
import { appendFileSync } from "node:fs";

export const CHECKS = {
  measure: ["measure"],
  setup: ["setup"],
  browser: ["conversation", "pages", "access", "flows"],
  verify: [
    "hot-follow-up", "kept-file", "full-check", "settling",
    "composer",
    "no-room", "killed-worker", "full-memory", "machine-off",
    "plan-first", "sonnet", "dev-server", "messages", "refused-account", "late-message", "kept-conversation",
    "models", "recipes", "earlier-saves", "marks",
  ],
};

const names = Object.values(CHECKS).flat();
const known = (name) => {
  if (!names.includes(name)) throw new Error(`There is no check "${name}". The checks are: ${names.join(", ")}`);
  return name;
};
const asked = (process.env.CHECKS ?? "").split(/[\s,]+/).filter(Boolean).map(known);

export const runsAll = !asked.length;
export const isChosen = (name) => runsAll || asked.includes(known(name));
export const chosenOf = (job) => CHECKS[job].filter(isChosen);
// The jobs that have something to do.
export const jobs = Object.keys(CHECKS).filter((job) => chosenOf(job).length);

// What to run again, as the names of one command: one check, or all that failed together.
const failed = new Set();
export const markFailed = (...checks) => void failed.add(checks.join(" "));

// Says at the end of a job that failed how to run only what failed. One that ended before it knew has to run again.
export function sayHowToRepeat(job) {
  process.on("exit", (code) => {
    if (!code) return;
    for (const checks of failed.size ? failed : [chosenOf(job).join(" ")]) {
      const command = `gh workflow run verify.yml -f checks="${checks}"`;
      console.log(process.env.GITHUB_ACTIONS ? `::notice title=Run only ${checks} again::${command}` : `Run only ${checks} again: ${command}`);
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\nRun only ${checks} again: \`${command}\`\n`);
    }
  });
}
