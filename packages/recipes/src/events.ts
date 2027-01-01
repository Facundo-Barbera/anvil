import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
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
const workflow = z.object({ id: z.number(), name: z.string(), path: z.string() });
const workflowRun = z.object({ id: z.number(), name: words, status: z.string().nullable(), conclusion: z.string().nullable(), html_url: z.string(), head_sha: z.string() });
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

async function pages<Item extends z.ZodType>(github: GitHub, path: string, item: Item, key?: string): Promise<z.output<Item>[]> {
  const items: z.output<Item>[] = [];
  for (let page = 1; ; page++) {
    const answer = await github.read(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    const found = z.array(item).parse(key ? (answer as Record<string, unknown>)[key] : answer);
    items.push(...found);
    if (found.length < 100) return items;
  }
}

const headOf = async (github: GitHub, branch: string) => z.object({ object: z.object({ sha: z.string() }) }).parse(await github.read(`git/ref/heads/${branch}`)).object.sha;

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

type Run = z.output<typeof workflowRun>;

async function ofRun(github: GitHub, name: string, run: Run) {
  const itself: Check = { id: run.id, name, conclusion: run.conclusion, url: run.html_url, output: null, ofActions: false };
  if (passes(run)) return verdictOf(github, run.head_sha, [itself]);
  const jobs = (await pages(github, `actions/runs/${run.id}/jobs`, workflowJob, "jobs")).map(({ html_url: url, ...job }): Check => ({ ...job, url, output: null, ofActions: true }));
  // One that GitHub could not start has no job that failed.
  return verdictOf(github, run.head_sha, jobs.every(passes) ? [...jobs, itself] : jobs);
}

// A run of a newer commit that contains this one. GitHub leaves out runs of a queue when newer ones arrive, and a release
// takes the newest commit there is.
async function ofNewer(github: GitHub, runs: string, name: string, sha: string) {
  const { commit } = z.object({ commit: z.object({ committer: z.object({ date: z.string() }) }) }).parse(await github.read(`commits/${sha}`));
  const since = await pages(github, `${runs}?created=${encodeURIComponent(`>=${commit.committer.date}`)}`, workflowRun, "workflow_runs");
  let failed: Run | null = null;
  let open = false;
  for (const run of since) {
    if (run.head_sha === sha || ["skipped", "cancelled"].includes(run.conclusion ?? "")) continue;
    const { status } = z.object({ status: z.string() }).parse(await github.read(`compare/${sha}...${run.head_sha}?per_page=1`));
    if (status !== "ahead") continue;
    if (run.conclusion === "success") return ofRun(github, name, run);
    if (run.status !== "completed") open = true;
    else failed ??= run;
  }
  return failed && !open ? ofRun(github, name, failed) : null;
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

// match is what a wait has to name, and look returns nothing until the event has happened.
const event = <Match extends z.ZodType>(match: Match, look: (github: GitHub, match: z.output<Match>) => Promise<Outputs | null>) => ({
  match,
  look: (github: GitHub, given: unknown) => look(github, match.parse(given)),
});

export const events: Record<string, ReturnType<typeof event>> = {
  // With pull, the number of a pull request at sha, only the checks that GitHub requires to merge it have to pass. With known: "true" too,
  // GitHub only has to know that the pull request is at sha.
  "github.checks": event(z.object({ sha: text.optional(), branch: text.optional(), pull: z.string().regex(/^\d+$/).optional(), known: z.literal("true").optional() }).refine(({ sha, branch }) => sha || branch, shaOrBranch), async (github, { sha, branch, pull, known }) => {
    const commit = sha ?? (await headOf(github, branch!));
    const runs = await pages(github, `commits/${commit}/check-runs`, checkRun, "check_runs");
    const state = pull ? await stateOfPull(github, Number(pull), commit) : "blocked";
    if (state === "unknown") return null;
    const checks: Check[] = runs.map(({ html_url: url, app, ...run }) => ({ ...run, url, ofActions: app?.slug === "github-actions" }));
    if (state === "open" || (pull && known)) return verdictOf(github, commit, checks.filter(passes));
    if (runs.some(({ status }) => status !== "completed")) return null;
    // GitHub can also require a status of the commit, which is no check run. Without the permission to read them in a private
    // repository, only the others count.
    const statuses = pull ? await pages(github, `commits/${commit}/status`, commitStatus, "statuses").catch(() => []) : [];
    for (const { id, context, state: conclusion, description, target_url: url } of statuses) {
      if (conclusion !== "pending") checks.push({ id, name: context, conclusion, url: url ?? null, output: { title: description }, ofActions: false });
    }
    // A check that was skipped says nothing, and others can still be on their way. While GitHub holds a pull request back,
    // one that it requires can be missing here, such as a job that needs another one.
    if (checks.every(passes) && (pull || !runs.some(({ conclusion }) => conclusion === "success"))) return null;
    return verdictOf(github, commit, checks);
  }),

  // workflow is its name, or the name of its file. With contained: "true", a run of a newer commit counts too.
  "github.workflow_run": event(
    z.object({ workflow: text, sha: text.optional(), branch: text.optional(), contained: z.literal("true").optional() }).refine(({ sha, branch }) => sha || branch, shaOrBranch),
    async (github, { workflow: wanted, sha, branch, contained }) => {
      const known = (await pages(github, "actions/workflows", workflow, "workflows")).find(({ name, path }) => name === wanted || path.split("/").at(-1) === wanted);
      if (!known) return null;
      const runs = `actions/workflows/${known.id}/runs`;
      const query = new URLSearchParams({ ...(sha ? { head_sha: sha } : {}), ...(branch ? { branch } : {}), per_page: "100" });
      const { workflow_runs: found } = z.object({ workflow_runs: z.array(workflowRun) }).parse(await github.read(`${runs}?${query}`));
      // The newest one comes first. One that was skipped says nothing.
      const run = found.find(({ conclusion }) => conclusion !== "skipped");
      const replaced = !run || run.conclusion === "cancelled";
      const newer = contained && sha && replaced ? await ofNewer(github, runs, known.name, sha) : null;
      if (newer) return newer;
      return run?.status === "completed" ? ofRun(github, known.name, run) : null;
    },
  ),

  "github.deployment": event(z.object({ sha: text.optional(), environment: text.optional() }).refine(({ sha, environment }) => sha || environment, { error: "needs sha or environment" }), async (github, match) => {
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
    if (!states.length || states.some(({ conclusion }) => ["pending", "queued", "in_progress"].includes(conclusion))) return null;
    return verdictOf(github, newest[0]!.sha, states);
  }),
};
