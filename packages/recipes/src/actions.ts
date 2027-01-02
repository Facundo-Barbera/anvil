import { RepositoryError } from "@anvil/protocol";
import { parseDocument } from "yaml";
import { z } from "zod";
import type { GitHub } from "./tools.js";

// What GitHub Actions has for a commit, and why it is not going to have more. Nothing here counts time: a cause is only
// given when what GitHub shows now leaves nothing on its way, and every look asks again.

const workflow = z.object({ id: z.number(), name: z.string(), path: z.string(), state: z.string() });
const workflowRun = z.object({
  id: z.number(),
  name: z.string().nullish(),
  workflow_id: z.number(),
  event: z.string(),
  status: z.string().nullable(),
  conclusion: z.string().nullable(),
  html_url: z.string(),
  head_sha: z.string(),
  head_branch: z.string().nullable(),
  created_at: z.string(),
  run_started_at: z.string().nullish(),
  updated_at: z.string(),
});
type Workflow = z.output<typeof workflow>;
export type Run = z.output<typeof workflowRun>;
const reference = z.object({ ref: z.string(), object: z.object({ sha: z.string() }) });

export async function pages<Item extends z.ZodType>(github: GitHub, path: string, item: Item, key?: string): Promise<z.output<Item>[]> {
  const items: z.output<Item>[] = [];
  for (let page = 1; ; page++) {
    const answer = await github.read(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    const found = z.array(item).parse(key ? (answer as Record<string, unknown>)[key] : answer);
    items.push(...found);
    if (found.length < 100) return items;
  }
}

// Null for what GitHub says is not there. Any other error says nothing about that.
const ifThere = <T>(work: Promise<T>) =>
  work.catch((error) => {
    if (error instanceof RepositoryError && ["not_found", "invalid_input"].includes(error.code)) return null;
    throw error;
  });

export const short = (commit: string) => commit.slice(0, 7);
export const workflowsOf = (github: GitHub) => pages(github, "actions/workflows", workflow, "workflows");
const runsOf = (github: GitHub, path: string) => pages(github, path, workflowRun, "workflow_runs");
// Only the newest 100, the newest one first.
export const newestRuns = async (github: GitHub, path: string) => z.object({ workflow_runs: z.array(workflowRun) }).parse(await github.read(`${path}&per_page=100`)).workflow_runs;
export const headOf = async (github: GitHub, branch: string) => (await ifThere(github.read(`git/ref/heads/${branch}`).then((answer) => reference.parse(answer))))?.object.sha ?? null;

// When the commit was made, or null if the repository does not have it.
export async function committedAt(github: GitHub, commit: string) {
  const found = await ifThere(github.read(`commits/${encodeURIComponent(commit)}`));
  return found ? z.object({ commit: z.object({ committer: z.object({ date: z.string() }) }) }).parse(found).commit.committer.date : null;
}

// How far the head is from the commit: "ahead" when it contains it, "identical", or another word when it does not.
async function compared(github: GitHub, commit: string, head: string) {
  const found = await ifThere(github.read(`compare/${encodeURIComponent(commit)}...${head}?per_page=1`));
  return found ? z.object({ status: z.string() }).parse(found).status : null;
}

const isBefore = async (github: GitHub, commit: string, head: string) => (await compared(github, commit, head)) === "ahead";

// What a wait is about. One that only names a commit is about the default branch as soon as that has it, and until then
// about the commit itself.
export async function branchOf(github: GitHub, { sha, branch }: { sha?: string; branch?: string }, main: string) {
  if (branch || !sha) return branch;
  const head = await headOf(github, main);
  return head && ["ahead", "identical"].includes((await compared(github, sha, head)) ?? "") ? main : undefined;
}

// A run for a pull request says nothing about the branch, even one of a fork whose branch has the same name.
const ofPullRequest = ({ event }: Run) => event.startsWith("pull_request");
// Which runs count for a wait about a branch. A commit that lands as it is keeps the runs of its pull request, which ended
// before the branch had it. Without a branch the wait is about a commit that did not land, and they count.
export const countsFor = (branch: string | undefined, main: string) => (run: Run) =>
  !branch || !ofPullRequest(run) || (branch !== main && run.head_branch === branch);
// What somebody started by hand or a clock did, such as a migration, says nothing about the commit it happened to run on.
const isAside = ({ event }: Run) => ["workflow_dispatch", "schedule"].includes(event);
const runsAt = (github: GitHub, sha: string) => runsOf(github, `actions/runs?head_sha=${sha}`);
export const isOver = ({ status }: Run) => status === "completed";
const saysNothing = ({ conclusion }: Run) => ["skipped", "cancelled"].includes(conclusion ?? "");

// The run of a newer commit that contains this one, on the branch or else on any. GitHub leaves out runs of a queue when
// newer ones arrive, a release takes the newest commit there is, and a commit that landed in a merge never gets its own.
// The closest one that passed answers, or else the closest one that failed.
export async function newerRun(github: GitHub, { id }: Workflow, { sha, since, branch, left }: { sha: string; since: string; branch: string | null; left: (run: Run) => Promise<boolean> }) {
  const query = new URLSearchParams({ created: `>=${since}`, ...(branch ? { branch } : {}) });
  let failed: Run | null = null;
  let open = false;
  for (const run of (await runsOf(github, `actions/workflows/${id}/runs?${query}`)).toReversed()) {
    if (run.head_sha === sha || saysNothing(run) || ofPullRequest(run) || !(await isBefore(github, sha, run.head_sha))) continue;
    if (await left(run)) continue;
    if (run.conclusion === "success") return { run, open: false };
    if (!isOver(run)) open = true;
    else failed ??= run;
  }
  return { run: open ? null : failed, open };
}

const workflowJob = z.object({ conclusion: z.string().nullable() });

// Whether a run passed without doing its work, because the release of a newer commit does it. One that starts after CI is
// named after the newest commit of the branch, whichever commit CI ended for, and can find a newer one when it looks. So
// a job it skipped only means that there was nothing to do if CI of its own commit had passed, and nothing was pushed
// while it ran.
export async function leftToNewer(github: GitHub, { path }: Workflow, run: Run, workflows: Workflow[]) {
  if (run.event !== "workflow_run" || run.conclusion !== "success") return false;
  const jobs = await pages(github, `actions/runs/${run.id}/jobs`, workflowJob, "jobs");
  if (!jobs.some(({ conclusion }) => conclusion === "skipped")) return false;
  const on = await triggersOf(github, path, run.head_sha);
  if (!on || on === "unreadable") return false;
  const { workflows: named = [] } = (on.workflow_run ?? {}) as { workflows?: string | string[] };
  const first = new Set(workflows.filter(({ name }) => [named].flat().includes(name)).map(({ id }) => id));
  const before = (await runsAt(github, run.head_sha)).filter((each) => first.has(each.workflow_id) && !ofPullRequest(each));
  if (!before.some((each) => each.conclusion === "success" && each.updated_at <= run.created_at)) return true;
  const query = new URLSearchParams({ event: "push", branch: run.head_branch ?? "", created: `${run.created_at}..${run.updated_at}` });
  return (await runsOf(github, `actions/runs?${query}`)).some(({ head_sha: sha }) => sha !== run.head_sha);
}

// Where a run can still come from: the newest commit of a branch, or one of a pull request.
type Place = { sha: string; branch: string | null; pulls: number[] };
type Known = Place & { main: string; runs: Run[]; workflows: Workflow[] };

type Triggers = Record<string, unknown>;

// Null if the commit does not have the file, and empty if nobody can read it.
async function fileOf(github: GitHub, path: string, sha: string): Promise<{ name?: unknown; on?: unknown } | null> {
  const file = await ifThere(github.read(`contents/${path}?ref=${sha}`));
  if (!file) return null;
  const { content } = z.object({ content: z.string() }).parse(file);
  const document = parseDocument(Buffer.from(content, "base64").toString("utf8"));
  return (document.errors.length ? null : (document.toJS() as { name?: unknown; on?: unknown } | null)) ?? {};
}

async function triggersOf(github: GitHub, path: string, sha: string): Promise<Triggers | "unreadable" | null> {
  const file = await fileOf(github, path, sha);
  if (!file) return null;
  const { on } = file;
  if (!on) return "unreadable";
  if (typeof on === "object" && on !== null && !Array.isArray(on)) return on as Triggers;
  return Object.fromEntries([on].flat().map((name) => [String(name), null]));
}

// A filter of GitHub, such as docs/** or release-?. It has its own signs for a path, and the others are as in a regular expression.
const fits = (pattern: string, name: string) =>
  new RegExp(
    `^${pattern.replace(/\\.|\*\*\/|\*\*|\*|[.^$|(){}]/g, (sign) => ({ "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*" })[sign] ?? (sign.startsWith("\\") ? sign : `\\${sign}`))}$`,
  ).test(name);

// The last pattern that fits decides, and one that starts with ! leaves out.
const isIn = (patterns: string | string[], name: string) =>
  [patterns].flat().reduce((found, pattern) => (pattern.startsWith("!") ? found && !fits(pattern.slice(1), name) : found || fits(pattern, name)), false);

type Filter = { branches?: string | string[]; "branches-ignore"?: string | string[]; tags?: unknown; "tags-ignore"?: unknown; paths?: string | string[]; "paths-ignore"?: string | string[] };
const filterOf = (given: unknown) => (given ?? {}) as Filter;

// Whether a push to the branch can start it, or a pull request into it.
function startsFor(given: unknown, branch: string) {
  const filter = filterOf(given);
  if (filter.branches) return isIn(filter.branches, branch);
  if (filter["branches-ignore"]) return !isIn(filter["branches-ignore"], branch);
  return !filter.tags && !filter["tags-ignore"];
}

// The words in the message of a commit for which GitHub starts nothing for its push or its pull request, or null. They do
// not stop what starts in another way, which includes pull_request_target.
async function skipsRuns(github: GitHub, sha: string) {
  const { commit } = z.object({ commit: z.object({ message: z.string() }) }).parse(await github.read(`commits/${sha}`));
  return /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|^skip-checks: ?true$/im.exec(commit.message)?.[0] ?? null;
}

const BY_HAND = ["workflow_dispatch", "workflow_call"];
const KNOWN = ["push", "pull_request", "pull_request_target", "workflow_run", ...BY_HAND];

function onlyRuns(name: string, on: Triggers) {
  const ways = [
    ...("pull_request" in on || "pull_request_target" in on ? ["for pull requests"] : []),
    ...("push" in on ? ["for pushes to other branches or tags"] : []),
    ...(BY_HAND.some((trigger) => trigger in on) ? ["when somebody starts it"] : []),
  ];
  return `${name} only runs ${ways.join(" or ") || "for something else"}`;
}

// Why no run of the workflow is on its way for a commit that has none, in words, or null while one can still come.
async function whyNone(github: GitHub, { id, name, path, state }: Workflow, known: Known, asked: number[] = []): Promise<string | null> {
  const { sha, branch, main, runs, workflows } = known;
  const pulled = known.pulls.length > 0;
  if (state !== "active") return `${name} is turned off on GitHub`;
  // GitHub makes some by itself, which have no file.
  if (!path.startsWith(".github/") || asked.includes(id)) return null;
  const on = await triggersOf(github, path, sha);
  // A pull request runs with the files of its base too.
  if (on === "unreadable") return null;
  if (!on) return pulled ? null : `${short(sha)} does not have the file ${path}`;

  const own = runs.filter((run) => run.workflow_id === id && run.head_branch === branch && !ofPullRequest(run));
  if (own.some((run) => !isOver(run))) return null;
  const ended = own.find(saysNothing);
  const past = ended && `${name} was ${ended.conclusion === "skipped" ? "skipped" : "canceled"} for ${short(sha)}`;
  // The others only run for the default branch, and can start at any time.
  if (branch === main && Object.keys(on).some((trigger) => !KNOWN.includes(trigger))) return null;

  const byPush = branch !== null && "push" in on && startsFor(on.push, branch);
  const byPull = pulled && "pull_request" in on;
  const words = byPush || byPull ? await skipsRuns(github, sha) : null;

  if (branch === main && "workflow_run" in on) {
    const { workflows: named = [] } = (on.workflow_run ?? {}) as { workflows?: string | string[] };
    const first = workflows.filter((other) => [named].flat().includes(other.name));
    const before = runs.filter((run) => first.some((other) => other.id === run.workflow_id));
    if (before.length) {
      // GitHub answers each run that ends with one of these, if only to skip it. Until it did, one is on its way.
      if (!past || before.some((run) => !isOver(run) || run.updated_at > ended.created_at)) return null;
      return `${past}. It starts after ${before.map((run) => `${run.name}, which ended with ${run.conclusion}`).join(", and ")}`;
    }
    // Its own push can start it as well.
    if (byPush && !words) return null;
    const causes = await Promise.all(first.map((other) => whyNone(github, other, known, [...asked, id])));
    if (!first.length || causes.includes(null)) return null;
    return `${name} starts after ${first.map((other) => other.name).join(" or ")}, and ${causes.join(", and ")}`;
  }
  if (past) return past;

  if (pulled && "pull_request_target" in on) return null;
  if (words) return `${short(sha)} says ${words}, so GitHub starts no ${name} for it`;
  if (byPull) return null;
  if (byPush) {
    // GitHub starts all runs of a push together, so when another one already ended this one was left out.
    const others = runs.filter((run) => run.workflow_id !== id && run.event === "push" && run.head_branch === branch && isOver(run));
    return others.length ? `GitHub started ${[...new Set(others.map((run) => run.name))].join(", ")} for the push of ${short(sha)}, and not ${name}` : null;
  }
  return onlyRuns(name, on);
}

// The newest commits that can still get a run that counts for this one: itself, and the one of the branch that has it.
async function placesOf(github: GitHub, sha: string, main: string, branch: string | undefined): Promise<Place[]> {
  const [heads, pulls, newest] = await Promise.all([
    pages(github, `commits/${sha}/branches-where-head`, z.object({ name: z.string() })),
    github.read("git/matching-refs/pull/").then((answer) => z.array(reference).parse(answer)),
    headOf(github, branch ?? main),
  ]);
  // A run of a pull request does not count for the default branch.
  const mine = branch === main ? [] : pulls.flatMap(({ ref, object }) => (ref.endsWith("/head") && object.sha === sha ? [Number(ref.split("/")[2])] : []));
  const on = branch ?? main;
  const names = new Set([...heads.map(({ name }) => name).filter((name) => !branch || name === branch), ...(newest === sha ? [on] : [])]);
  const places = [...names].map((name): Place => ({ sha, branch: name, pulls: mine }));
  if (mine.length && !places.length) places.push({ sha, branch: null, pulls: mine });
  if (newest && newest !== sha && (await isBefore(github, sha, newest))) places.push({ sha: newest, branch: on, pulls: [] });
  return places;
}

type Missing = {
  // What is missing, such as "CI run" or "check".
  what: string;
  sha: string;
  branch?: string;
  // A run on any branch counts, and anvil does not know all that contain the commit.
  anywhere?: boolean;
  why: (place: Known) => Promise<string | null>;
};

// Why what is waited for is not coming for the commit, or null while it can still come.
async function whyMissing(github: GitHub, workflows: Workflow[], { what, sha, branch, anywhere, why }: Missing): Promise<string | null> {
  const main = await github.defaultBranch();
  const places = await placesOf(github, sha, main, branch);
  const none = `No ${what} exists for ${short(sha)}`;
  if (anywhere && !places.some((place) => place.branch === main)) return null;
  if (!places.length) return `${none}, and ${nowhere(branch, main)}.`;
  const causes = await Promise.all(places.map(async (place) => why({ ...place, main, workflows, runs: await runsAt(github, place.sha) })));
  if (causes.includes(null)) return null;
  const newer = places.find((place) => place.sha !== sha);
  const where = newer ? `, and none that counts for ${short(newer.sha)}, the newest commit of ${newer.branch}, which contains it` : "";
  return `${none}${where}: ${[...new Set(causes)].join("; ")}.`;
}

const nowhere = (branch: string | undefined, main: string) => `nothing can start one: it is not on ${branch ?? main}${branch ? "" : ", and it is not the newest commit of any branch or pull request"}`;

export const whyNoRun = (github: GitHub, workflows: Workflow[], wanted: Workflow, about: Pick<Missing, "sha" | "branch" | "anywhere">) =>
  whyMissing(github, workflows, { ...about, what: `${wanted.name} run`, why: (place) => whyNone(github, wanted, place) });

export const whyNoCheck = async (github: GitHub, sha: string, branch?: string) => {
  const workflows = (await workflowsOf(github)).filter(({ state }) => state === "active");
  return whyMissing(github, workflows, {
    what: "check that says something",
    sha,
    branch,
    async why(place) {
      const suites = await pages(github, `commits/${place.sha}/check-suites`, z.object({ status: z.string().nullable(), app: z.object({ slug: z.string().nullish() }).nullish() }), "check_suites");
      // Another app that did not answer yet can still do it, and nobody knows when.
      if (suites.some(({ status, app }) => app?.slug !== "github-actions" && status !== "completed")) return null;
      const causes = await Promise.all(workflows.map((each) => whyNone(github, each, place)));
      if (causes.includes(null)) return null;
      return causes.join("; ") || "the repository has no workflow that is turned on";
    },
  });
};

// From here on it is about CI, which is one workflow, and about exactly one commit: a newer one never answers for it.

// A project can name the workflow or its file.
const isNamed = ({ name, path }: Pick<Workflow, "name" | "path">, wanted: string) => name === wanted || path.split("/").at(-1) === wanted;
// GitHub keeps one that was deleted or turned off in the list, where another one can have its name.
export const workflowNamed = (workflows: Workflow[], wanted: string) =>
  workflows.find((each) => each.state === "active" && isNamed(each, wanted)) ?? workflows.find((each) => isNamed(each, wanted));

// Whether the commit brings a workflow that the list of GitHub does not have yet.
export async function bringsWorkflow(github: GitHub, sha: string, wanted: string) {
  const files = z.array(z.object({ path: z.string() })).parse((await ifThere(github.read(`contents/.github/workflows?ref=${sha}`))) ?? []);
  const named = await Promise.all(
    files.filter(({ path }) => /\.ya?ml$/.test(path)).map(async ({ path }) => isNamed({ path, name: String((await fileOf(github, path, sha))?.name ?? path) }, wanted)),
  );
  return named.includes(true);
}

// The newest run of the workflow for exactly this commit. On a branch it is the one of its push or of its merge queue, and
// not one of another branch that had the same commit.
export async function runOfCi(github: GitHub, { id }: Workflow, sha: string, branch: string | undefined, main: string): Promise<Run | undefined> {
  const counts = countsFor(branch, main);
  const runs = (await runsOf(github, `actions/workflows/${id}/runs?head_sha=${sha}`)).filter(
    (run) => counts(run) && !isAside(run) && (!branch || run.head_branch === branch || run.event === "merge_group"),
  );
  return runs.find(({ conclusion }) => conclusion !== "skipped") ?? runs[0];
}

const pushed = z.object({ before: z.string(), after: z.string() });

// The push that left the branch at the commit, "inside" if the commit came with a newer one in the same push, for which
// GitHub starts nothing, or null while GitHub does not show it.
async function pushOf(github: GitHub, sha: string, branch: string) {
  const [head, pushes] = await Promise.all([
    headOf(github, branch),
    github.read(`activity?${new URLSearchParams({ ref: `refs/heads/${branch}`, per_page: "100" })}`).then((answer) => z.array(pushed).parse(answer)),
  ]);
  const own = pushes.find(({ after }) => after === sha);
  if (own) return own;
  return pushes.length < 100 && pushes[0]?.after === head ? "inside" : null;
}

// Null where GitHub does not show all that changed. For a push it compares both commits, and for a pull request what the
// head has since it left the base.
async function changedFiles(github: GitHub, from: string, to: string, isPush: boolean) {
  const found = await ifThere(github.read(`compare/${encodeURIComponent(from)}...${to}?per_page=1`));
  if (!found) return null;
  const { status, total_commits: commits, files } = z.object({ status: z.string(), total_commits: z.number(), files: z.array(z.object({ filename: z.string() })).default([]) }).parse(found);
  // GitHub runs everything for a push of more than 1000 commits, and its answer has no more than 300 files.
  return (isPush && status !== "ahead") || commits > 1_000 || files.length >= 300 ? null : files.map(({ filename }) => filename);
}

const filtersPaths = (given: unknown) => "paths" in filterOf(given) || "paths-ignore" in filterOf(given);
function leavesOut(given: unknown, files: string[]) {
  const { paths, "paths-ignore": ignored } = filterOf(given);
  return paths ? !files.some((file) => isIn(paths, file)) : files.every((file) => isIn(ignored ?? [], file));
}

// What a commit without a run of CI gets: none because its path filters leave the commit out, none for another reason that
// stays, or none as it is now, where stuck says why or is null while one is on its way.
type NoCi = { conclusion: "skipped" | "none"; why: string } | { stuck: string | null };
const onItsWay: NoCi = { stuck: null };

async function whyNoCiAt(github: GitHub, ci: Workflow, known: Known): Promise<NoCi> {
  const { sha, branch, pulls: numbers, main, runs } = known;
  const { name, path } = ci;
  // What did not land yet can still get a pull request, which starts more than a push.
  const ends = (why: string): NoCi => (branch === main ? { conclusion: "none", why } : { stuck: why });
  const skipped: NoCi = { conclusion: "skipped", why: `The path filters of ${name} leave out everything that ${short(sha)} changes` };
  if (!path.startsWith(".github/")) return onItsWay;
  const on = await triggersOf(github, path, sha);
  if (on === "unreadable") return onItsWay;
  if (!on) return numbers.length ? onItsWay : ends(`${short(sha)} does not have the file ${path}`);

  const byPush = branch !== null && "push" in on && startsFor(on.push, branch);
  const open = "pull_request" in on || "pull_request_target" in on ? await openPulls(github, numbers, sha) : [];
  if (open.length && "pull_request_target" in on) return onItsWay;
  const byPull = open.filter(({ base }) => startsFor(on.pull_request, base.ref));
  if (byPush || byPull.length) {
    const words = await skipsRuns(github, sha);
    if (words) return { conclusion: "none", why: `${short(sha)} says ${words}, so GitHub starts no ${name} for it` };
  }
  if (byPull.length) {
    if (!filtersPaths(on.pull_request)) return onItsWay;
    const changed = await Promise.all(byPull.map(({ base }) => changedFiles(github, base.ref, sha, false)));
    if (!changed.every((files) => files && leavesOut(on.pull_request, files))) return onItsWay;
    if (!byPush) return skipped;
  }
  if (byPush) {
    const push = await pushOf(github, sha, branch);
    if (!push) return onItsWay;
    if (push === "inside") return ends(`${short(sha)} came to ${branch} in a push with newer commits, and GitHub only starts ${name} for the newest one`);
    if (filtersPaths(on.push)) {
      // A branch that the push made has nothing before it, so what counts is what it adds.
      const isNew = /^0+$/.test(push.before);
      const files = await changedFiles(github, isNew ? main : push.before, sha, !isNew);
      if (files && leavesOut(on.push, files)) return skipped;
    }
    // GitHub starts all runs of a push together.
    const others = runs.filter((run) => run.event === "push" && run.head_branch === branch && isOver(run));
    return { stuck: others.length ? `GitHub started ${[...new Set(others.map((run) => run.name))].join(", ")} for the push of ${short(sha)}, and not ${name}` : null };
  }
  // Runs of a clock do not count, and one of a merge queue would be there already. The others can start at any time.
  if (branch === main && Object.keys(on).some((trigger) => ![...KNOWN, "schedule", "merge_group"].includes(trigger))) return onItsWay;
  if (branch === main && "workflow_run" in on) {
    const why = await whyNone(github, ci, known);
    return why ? ends(why) : onItsWay;
  }
  return ends(onlyRuns(name, on));
}

const pullRequest = z.object({ state: z.string(), head: z.object({ sha: z.string() }), base: z.object({ ref: z.string() }) });
const openPulls = async (github: GitHub, numbers: number[], sha: string) =>
  (await Promise.all(numbers.map(async (number) => pullRequest.parse(await github.pullRequest(number))))).filter(({ state, head }) => state === "open" && head.sha === sha);

export async function whyNoCi(github: GitHub, workflows: Workflow[], ci: Workflow, sha: string, branch: string | undefined, main: string): Promise<NoCi> {
  if (ci.state !== "active") return { conclusion: "none", why: `${ci.name} is turned off on GitHub` };
  const places = branch === main ? [{ sha, branch, pulls: [] }] : (await placesOf(github, sha, main, branch)).filter((place) => place.sha === sha);
  if (!places.length) return { stuck: `No ${ci.name} run exists for ${short(sha)}, and ${nowhere(branch, main)}.` };
  const runs = await runsAt(github, sha);
  const causes = await Promise.all(places.map((place) => whyNoCiAt(github, ci, { ...place, main, runs, workflows })));
  // One that can still come counts first, and one that only has to be started next.
  const open = causes.filter((cause) => "stuck" in cause);
  const first = open.find(({ stuck }) => stuck === null) ?? causes.find((cause) => "conclusion" in cause && cause.conclusion === "skipped") ?? open[0] ?? causes[0]!;
  return "stuck" in first && first.stuck ? { stuck: `No ${ci.name} run exists for ${short(sha)}: ${first.stuck}.` } : first;
}
