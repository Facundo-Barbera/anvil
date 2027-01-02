import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { branchOf, bringsWorkflow, committedAt, countsFor, headOf, isOver, leftToNewer, newerRun, newestRuns, pages, runOfCi, short, whyNoCheck, whyNoCi, whyNoRun, workflowNamed, workflowsOf, type Run } from "./actions.js";
import type { Outputs } from "./shape.js";
import type { GitHub } from "./tools.js";

const words = z.string().nullish();
const checkRun = z.object({
  id: z.number(),
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullable(),
  html_url: z.string().nullable(),
  output: z.object({ title: words, summary: words, text: words }).nullish(),
  app: z.object({ slug: words }).nullish(),
});
const commitStatus = z.object({ id: z.number(), context: z.string(), state: z.string(), description: words, target_url: words });
const workflowJob = z.object({
  id: z.number(),
  name: z.string(),
  conclusion: z.string().nullable(),
  html_url: z.string().nullable(),
  steps: z.array(z.object({ name: z.string(), conclusion: z.string().nullish() })).nullish(),
});
const annotation = z.object({ path: words, start_line: z.number().nullish(), annotation_level: words, title: words, message: words });
const deployment = z.object({ id: z.number(), sha: z.string(), environment: z.string() });
const deploymentStatus = z.object({ state: z.string(), description: words, log_url: words, target_url: words });

const PASSED = ["success", "neutral", "skipped"];
const passes = ({ conclusion }: { conclusion: string | null }) => PASSED.includes(conclusion ?? "");

// How much of a report or a log an agent gets to read. The address of the check has all of it.
const EXCERPT = 6_000;
const startOf = (text: string) => (text.length <= EXCERPT ? text : `${text.slice(0, EXCERPT).replace(/\n[^\n]*$/, "")}\n…`);
const endOf = (text: string) => (text.length <= EXCERPT ? text : `…\n${text.slice(-EXCERPT).replace(/^[^\n]*\n/, "")}`);

// What the step that failed printed, without the times of GitHub and without the steps around it.
function failedPart(log: string) {
  const lines = log.split(/\r?\n/).map((line) => stripVTControlCharacters(line).replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, ""));
  const ended = lines.findIndex((line) => line.startsWith("##[error]Process completed"));
  const end = ended >= 0 ? ended : lines.findLastIndex((line) => line.startsWith("##[error]"));
  const until = end >= 0 ? lines.slice(0, end + 1) : lines;
  const ran = until.findLastIndex((line) => line.startsWith("##[group]Run "));
  const printed = until.findIndex((line, index) => index > ran && line.startsWith("##[endgroup]"));
  return endOf(until.slice(ran < 0 ? 0 : (printed < 0 ? ran : printed) + 1).join("\n").trim());
}

type Check = Pick<z.output<typeof checkRun>, "id" | "name" | "conclusion" | "output"> & { url: string | null; ofActions: boolean };

// Why a check failed, as far as GitHub lets anvil read it. What it does not is left out, because that it failed is known.
async function explain(github: GitHub, { id, name, conclusion, url, output, ofActions }: Check) {
  const ifThere = <T>(work: Promise<T>) => work.catch(() => null);
  // A job of GitHub Actions and its check have the same id.
  const [job, notes, log] = await Promise.all([
    ofActions ? ifThere(github.read(`actions/jobs/${id}`).then((answer) => workflowJob.parse(answer))) : null,
    ifThere(pages(github, `check-runs/${id}/annotations`, annotation)),
    ofActions ? ifThere(github.read(`actions/jobs/${id}/logs`)) : null,
  ]);
  const steps = (job?.steps ?? []).flatMap((step) => (step.conclusion === "failure" ? [step.name] : []));
  const said = [output?.title, output?.summary, output?.text].flatMap((text) => (text?.trim() ? [startOf(text.trim())] : []));
  // That a command ended with an error is in every log and says nothing about it.
  const found = (notes ?? [])
    .filter(({ annotation_level: level, message }) => level === "failure" && message && !message.startsWith("Process completed with exit code"))
    .map(({ path, start_line: line, title, message }) => [path && path !== ".github" ? `${path}${line ? `:${line}` : ""}` : null, title, message].filter(Boolean).join(": "));
  const printed = typeof log === "string" ? failedPart(log) : "";

  const why = steps.join(", ") || output?.title?.trim();
  const details = found.length ? found : said.length ? [said.join("\n")] : printed ? [printed] : [String(why ?? conclusion)];
  return {
    summary: `${name}: ${conclusion}${why ? ` (${why})` : ""} ${url ?? ""}`.trim(),
    feedback: [
      `${name}: ${conclusion}${url ? `\n${url}` : ""}${steps.length ? `\nFailed step: ${steps.join(", ")}` : ""}`,
      ...said,
      ...(found.length ? [startOf(found.map((note) => `- ${note}`).join("\n"))] : []),
      ...(printed ? [`The end of its log:\n${printed}`] : []),
    ].join("\n\n"),
    findings: details.map((detail) => `${name}: ${detail}`),
  };
}

// What every event about checks says: whether they passed, and for an agent that has to fix them, why not.
async function verdictOf(github: GitHub, commit: string, checks: Check[]): Promise<Outputs> {
  const read = await Promise.all(checks.map(async (check) => ({ check, why: passes(check) ? null : await explain(github, check) })));
  const failed = read.flatMap(({ why }) => why ?? []);
  return {
    passed: !failed.length,
    conclusion: failed.length ? "failure" : "success",
    summary: (failed.length ? failed.map(({ summary }) => summary) : checks.map(({ name, conclusion, url }) => `${name}: ${conclusion} ${url ?? ""}`)).join("\n"),
    feedback: failed.map(({ feedback }) => feedback).join("\n\n") || null,
    findings: failed.flatMap(({ findings }) => findings),
    // One that failed says why itself too, for who is only interested in some of them.
    checks: read.map(({ check: { name, conclusion, url }, why }) => ({ name, conclusion, url, ...(why && { feedback: why.feedback, findings: why.findings }) })),
    commit,
  };
}

// updated_at of a run that ended is when it did.
const aboutRun = ({ id, html_url: url, created_at, run_started_at: started, updated_at: ended_at }: Run) => ({ id, url, created_at, started_at: started ?? created_at, ended_at });

async function ofRun(github: GitHub, name: string, run: Run): Promise<Outputs> {
  const itself: Check = { id: run.id, name, conclusion: run.conclusion, url: run.html_url, output: null, ofActions: false };
  if (passes(run)) return { ...(await verdictOf(github, run.head_sha, [itself])), run: aboutRun(run) };
  const all = (await pages(github, `actions/runs/${run.id}/jobs`, workflowJob, "jobs")).map(({ html_url: url, ...job }): Check => ({ ...job, url, output: null, ofActions: true }));
  // One that was canceled because another one failed has nothing to fix.
  const jobs = all.filter(({ conclusion }) => conclusion !== "cancelled");
  // One that GitHub could not start has no job that failed.
  return { ...(await verdictOf(github, run.head_sha, jobs.every(passes) ? [...jobs, itself] : jobs)), run: aboutRun(run) };
}

const pullRequest = z.object({ state: z.string(), mergeable_state: z.string(), head: z.object({ sha: z.string(), ref: z.string() }) });

// Whether GitHub holds it back at that commit. It takes a moment until it knows about a new one. open also means that there
// is nothing to wait for: it was closed, or somebody else moved it.
async function stateOfPull(github: GitHub, number: number, commit: string): Promise<"blocked" | "unknown" | "open"> {
  const { state, mergeable_state: mergeable, head } = pullRequest.parse(await github.pullRequest(number));
  if (state !== "open") return "open";
  if (head.sha !== commit) return (await headOf(github, head.ref)) === commit ? "unknown" : "open";
  return mergeable === "unknown" || mergeable === "blocked" ? mergeable : "open";
}

const text = z.string().trim().min(1);
const shaOrBranch = { error: "needs sha or branch" };

// What a look found: that it happened, or that it did not yet. stuck says why nothing on GitHub is going to make it happen,
// as it is now, and is null while something can.
type Look = { outputs: Outputs } | { stuck: string | null };
const notYet: Look = { stuck: null };
const noCommit = (sha: string): Look => ({ stuck: `Commit ${short(sha)} does not exist in this repository.` });
const noBranch = (branch: string): Look => ({ stuck: `Branch ${branch} does not exist in this repository.` });

// What GitHub asks of a pull request at that commit before it can be merged.
async function checksOfPull(github: GitHub, number: number, commit: string, known: boolean): Promise<Look> {
  const runs = await pages(github, `commits/${commit}/check-runs`, checkRun, "check_runs");
  const state = await stateOfPull(github, number, commit);
  if (state === "unknown") return notYet;
  const checks = runs.map(({ html_url: url, app, ...run }): Check => ({ ...run, url, ofActions: app?.slug === "github-actions" }));
  if (state === "open" || known) return { outputs: await verdictOf(github, commit, checks.filter(passes)) };
  if (runs.some(({ status }) => status !== "completed")) return notYet;
  // GitHub can also require a status of the commit, which is no check run. Without the permission to read them in a private
  // repository, only the others count.
  const statuses = await pages(github, `commits/${commit}/status`, commitStatus, "statuses").catch(() => null);
  for (const { id, context, state: conclusion, description, target_url: url } of statuses ?? []) {
    if (conclusion !== "pending") checks.push({ id, name: context, conclusion, url: url ?? null, output: { title: description }, ofActions: false });
  }
  if (!checks.every(passes)) return { outputs: await verdictOf(github, commit, checks) };
  // One that it requires can be missing here, such as a job that needs another one, or a status that is still on its way.
  if (!statuses || statuses.some((status) => status.state === "pending") || runs.some(({ conclusion }) => conclusion === "success")) return notYet;
  return { stuck: await whyNoCheck(github, commit) };
}

// How CI ended for the commit without saying anything about the work in it.
const withoutVerdict = (name: string, conclusion: "skipped" | "none" | "cancelled", why: string, commit: string, run: Run | null): Look => {
  const passed = conclusion === "skipped";
  const said = passed ? {} : { feedback: why, findings: [why] };
  return {
    outputs: { passed, conclusion, summary: why, feedback: null, findings: [], ...said, checks: [{ name, conclusion, url: run?.html_url ?? null, ...said }], commit, run: run && aboutRun(run) },
  };
};

// What the run of CI for exactly that commit says. A commit that never gets one ends too, by what GitHub shows about it.
async function ciOf(github: GitHub, commit: string, branch: string | undefined, main: string, wanted: string): Promise<Look> {
  const workflows = await workflowsOf(github);
  const ci = workflowNamed(workflows, wanted);
  if (!ci) return (await bringsWorkflow(github, commit, wanted)) ? notYet : withoutVerdict(wanted, "none", `No CI ran for ${short(commit)}: no workflow named ${wanted} exists in this repository.`, commit, null);
  const run = await runOfCi(github, ci, commit, branch, main);
  if (run && !isOver(run)) return notYet;
  if (run?.conclusion === "cancelled") return withoutVerdict(ci.name, "cancelled", `${ci.name} was canceled for ${short(commit)}, so nothing says whether it passes: ${run.html_url}`, commit, run);
  if (run) return { outputs: { ...(await ofRun(github, ci.name, run)), ...(run.conclusion === "skipped" && { conclusion: "skipped" }) } };
  const missing = await whyNoCi(github, workflows, ci, commit, branch, main);
  return "stuck" in missing ? missing : withoutVerdict(ci.name, missing.conclusion, `No CI ran for ${short(commit)}: ${missing.why}.`, commit, null);
}

// match is what a wait has to name.
const event = <Match extends z.ZodType>(match: Match, look: (github: GitHub, match: z.output<Match>) => Promise<Look>) => ({
  match,
  look: (github: GitHub, given: unknown) => look(github, match.parse(given)),
});

export const events: Record<string, ReturnType<typeof event>> = {
  // The run of CI for that commit, and never the one of a newer commit. workflow is its name or its file, instead of the one
  // that the project names. With pull, the number of a pull request at sha, it is about the checks that GitHub requires to
  // merge it. With known: "true" too, GitHub only has to know that the pull request is at sha.
  "github.checks": event(z.object({ sha: text.optional(), branch: text.optional(), pull: z.string().regex(/^\d+$/).optional(), known: z.literal("true").optional(), workflow: text.optional() }).refine(({ sha, branch }) => sha || branch, shaOrBranch), async (github, { sha, branch: named, pull, known, workflow }) => {
    const commit = sha ?? (await headOf(github, named!));
    if (!commit) return noBranch(named!);
    if (sha && !(await committedAt(github, sha))) return noCommit(sha);
    if (pull) return checksOfPull(github, Number(pull), commit, Boolean(known));
    const main = await github.defaultBranch();
    const branch = await branchOf(github, { sha, branch: named }, main);
    return ciOf(github, commit, branch, main, workflow ?? (await github.ciWorkflow()));
  }),

  // workflow is its name, or the name of its file. A commit without a run of its own takes the one of a newer commit of the
  // default branch that contains it, and with contained: "true" one of any branch, which then has to be one that did its
  // work and did not leave it to a newer one. With sha and branch it is about the commit
  // on that branch, and so it is with only the sha of a commit that the default branch has.
  "github.workflow_run": event(
    z.object({ workflow: text, sha: text.optional(), branch: text.optional(), contained: z.literal("true").optional() }).refine(({ sha, branch }) => sha || branch, shaOrBranch),
    async (github, { workflow: wanted, sha, branch: named, contained }) => {
      const workflows = await workflowsOf(github);
      const known = workflowNamed(workflows, wanted);
      if (!known) return { stuck: `No workflow named ${wanted} exists in this repository.` };
      const main = await github.defaultBranch();
      const branch = await branchOf(github, { sha, branch: named }, main);
      const counts = countsFor(branch, main);
      // A release can also run for a tag of the commit, which GitHub gives as its branch.
      const query = new URLSearchParams({ ...(sha ? { head_sha: sha } : {}), ...(branch && !(sha && contained) ? { branch } : {}) });
      const left = async (each: Run) => contained === "true" && (await leftToNewer(github, known, each, workflows));
      // The newest one comes first. One that was skipped says nothing.
      let run: Run | undefined;
      for (const each of await newestRuns(github, `actions/workflows/${known.id}/runs?${query}`)) {
        if (each.conclusion === "skipped" || !counts(each) || (await left(each))) continue;
        run = each;
        break;
      }
      const ended = async (of: Run): Promise<Look> => ({ outputs: await ofRun(github, known.name, of) });
      if (run && run.status !== "completed") return notYet;
      // A newer one can still bring what this one did not.
      if (run && (contained ? passes(run) : run.conclusion !== "cancelled")) return ended(run);

      const since = sha && (await committedAt(github, sha));
      if (sha && !since) return noCommit(sha);
      if (sha && since) {
        const newer = await newerRun(github, known, { sha, since, branch: contained ? null : (branch ?? main), left });
        if (newer.run) return ended(newer.run);
        if (newer.open) return notYet;
      }
      if (run) return ended(run);
      const commit = sha ?? (await headOf(github, branch!));
      if (!commit) return noBranch(branch!);
      return { stuck: await whyNoRun(github, workflows, known, { sha: commit, branch, anywhere: contained === "true" }) };
    },
  ),

  "github.deployment": event(z.object({ sha: text.optional(), environment: text.optional() }).refine(({ sha, environment }) => sha || environment, { error: "needs sha or environment" }), async (github, match) => {
    if (match.sha && !(await committedAt(github, match.sha))) return noCommit(match.sha);
    const found = z.array(deployment).parse(await github.read(`deployments?${new URLSearchParams({ ...match, per_page: "100" })}`));
    // The newest one of each environment, which comes first.
    const newest = found.filter(({ environment }, index) => found.findIndex((other) => other.environment === environment) === index);
    const states = await Promise.all(
      newest.map(async ({ id, environment }) => {
        const statuses = z.array(deploymentStatus).parse(await github.read(`deployments/${id}/statuses?per_page=100`));
        // It becomes inactive when a newer one replaces it, whatever came of it before.
        const { state, description, log_url, target_url } = statuses.find((status) => status.state !== "inactive") ?? statuses[0] ?? { state: "pending" };
        return { id, name: environment, conclusion: state, url: log_url || target_url || null, output: { title: description }, ofActions: false };
      }),
    );
    if (!states.length || states.some(({ conclusion }) => ["pending", "queued", "in_progress"].includes(conclusion))) return notYet;
    return { outputs: await verdictOf(github, newest[0]!.sha, states) };
  }),
};
