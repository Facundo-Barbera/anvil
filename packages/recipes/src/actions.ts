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
  check_suite_id: z.number().nullish(),
  event: z.string(),
  status: z.string().nullable(),
  conclusion: z.string().nullable(),
  html_url: z.string(),
  head_sha: z.string(),
  head_branch: z.string().nullable(),
  created_at: z.string(),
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

export const isBefore = async (github: GitHub, commit: string, head: string) => (await compared(github, commit, head)) === "ahead";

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
export const isAside = ({ event }: Run) => ["workflow_dispatch", "schedule"].includes(event);
export const runsAt = (github: GitHub, sha: string) => runsOf(github, `actions/runs?head_sha=${sha}`);
const isOver = ({ status }: Run) => status === "completed";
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
type Place = { sha: string; branch: string | null; pulled: boolean };
type Known = Place & { main: string; runs: Run[]; workflows: Workflow[] };

type Triggers = Record<string, unknown>;

// Null if the commit does not have the file.
async function triggersOf(github: GitHub, path: string, sha: string): Promise<Triggers | "unreadable" | null> {
  const file = await ifThere(github.read(`contents/${path}?ref=${sha}`));
  if (!file) return null;
  const { content } = z.object({ content: z.string() }).parse(file);
  const document = parseDocument(Buffer.from(content, "base64").toString("utf8"));
  const on: unknown = document.errors.length ? null : (document.toJS() as { on?: unknown } | null)?.on;
  if (!on) return "unreadable";
  if (typeof on === "object" && on !== null && !Array.isArray(on)) return on as Triggers;
  return Object.fromEntries([on].flat().map((name) => [String(name), null]));
}

// Whether a push to the branch can start it. A pattern might fit, so it counts as one that does.
function startsOnPush(given: unknown, branch: string) {
  const filter = (given ?? {}) as { branches?: string | string[]; "branches-ignore"?: string | string[]; tags?: unknown; "tags-ignore"?: unknown };
  if (filter.branches) return [filter.branches].flat().some((name) => name === branch || /[*?+![\]]/.test(name));
  if (filter["branches-ignore"]) return ![filter["branches-ignore"]].flat().includes(branch);
  return !filter.tags && !filter["tags-ignore"];
}

// The words in the message of a commit for which GitHub starts nothing for its push or its pull request, or null. They do
// not stop what starts in another way, which includes pull_request_target.
async function skipsRuns(github: GitHub, sha: string) {
  const { commit } = z.object({ commit: z.object({ message: z.string() }) }).parse(await github.read(`commits/${sha}`));
  return /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|^skip-checks: ?true$/im.exec(commit.message)?.[0] ?? null;
}

// Whether GitHub is about to start a run for the push that brought the commit to the branch. It starts all of a push
// together, so one is enough to know that it did. A filter that might leave the commit out promises nothing.
export async function isPushStarting(github: GitHub, sha: string, branch: string, runs: Run[]) {
  if (runs.some((run) => run.event === "push" && run.head_branch === branch)) return false;
  if (await skipsRuns(github, sha)) return false;
  const files = (await workflowsOf(github)).filter(({ state, path }) => state === "active" && path.startsWith(".github/"));
  const triggers = await Promise.all(files.map(({ path }) => triggersOf(github, path, sha)));
  return triggers.some((on) => {
    if (!on || on === "unreadable" || !("push" in on)) return false;
    const filter = (on.push ?? {}) as Record<string, unknown>;
    if ("paths" in filter || "paths-ignore" in filter) return false;
    return "branches" in filter ? [filter.branches].flat().includes(branch) && ![filter.branches].flat().some((name) => String(name).startsWith("!")) : !("branches-ignore" in filter) && startsOnPush(filter, branch);
  });
}

const BY_HAND = ["workflow_dispatch", "workflow_call"];
const KNOWN = ["push", "pull_request", "pull_request_target", "workflow_run", ...BY_HAND];

// Why no run of the workflow is on its way for a commit that has none, in words, or null while one can still come.
async function whyNone(github: GitHub, { id, name, path, state }: Workflow, known: Known, asked: number[] = []): Promise<string | null> {
  const { sha, branch, pulled, main, runs, workflows } = known;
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

  const byPush = branch !== null && "push" in on && startsOnPush(on.push, branch);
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
  const ways = [
    ...("pull_request" in on || "pull_request_target" in on ? ["for pull requests"] : []),
    ...("push" in on ? ["for pushes to other branches or tags"] : []),
    ...(BY_HAND.some((trigger) => trigger in on) ? ["when somebody starts it"] : []),
  ];
  return `${name} only runs ${ways.join(" or ") || "for something else"}`;
}

// The newest commits that can still get a run that counts for this one: itself, and the one of the branch that has it.
async function placesOf(github: GitHub, sha: string, main: string, branch: string | undefined): Promise<Place[]> {
  const [heads, pulls, newest] = await Promise.all([
    pages(github, `commits/${sha}/branches-where-head`, z.object({ name: z.string() })),
    github.read("git/matching-refs/pull/").then((answer) => z.array(reference).parse(answer)),
    headOf(github, branch ?? main),
  ]);
  // A run of a pull request does not count for the default branch.
  const pulled = branch !== main && pulls.some(({ ref, object }) => ref.endsWith("/head") && object.sha === sha);
  const on = branch ?? main;
  const names = new Set([...heads.map(({ name }) => name).filter((name) => !branch || name === branch), ...(newest === sha ? [on] : [])]);
  const places = [...names].map((name): Place => ({ sha, branch: name, pulled }));
  if (pulled && !places.length) places.push({ sha, branch: null, pulled });
  if (newest && newest !== sha && (await isBefore(github, sha, newest))) places.push({ sha: newest, branch: on, pulled: false });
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
  if (!places.length) return `${none}, and nothing can start one: it is not on ${branch ?? main}${branch ? "" : ", and it is not the newest commit of any branch or pull request"}.`;
  const causes = await Promise.all(places.map(async (place) => why({ ...place, main, workflows, runs: await runsAt(github, place.sha) })));
  if (causes.includes(null)) return null;
  const newer = places.find((place) => place.sha !== sha);
  const where = newer ? `, and none that counts for ${short(newer.sha)}, the newest commit of ${newer.branch}, which contains it` : "";
  return `${none}${where}: ${[...new Set(causes)].join("; ")}.`;
}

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
