import { z } from "zod";
import type { RepositoryChange, RepositoryChanged } from "@anvil/protocol";
import type { Result } from "./engine.js";
import type { MachineCode, Outputs, ThreadOptions, WaitOptions } from "./shape.js";
import type { GitHub } from "./tools.js";

// What a landing leaves in the records of its run next to its step, so that each pass goes on where the last one ended.
type Parts = {
  // Of the step that lands.
  step: string;
  has(name: string): boolean;
  // What was stored under that name, or what make returns, which is then stored.
  keep(name: string, make: () => Promise<Outputs>): Promise<Outputs>;
  // Null while it works.
  run(name: string, start: { thread: ThreadOptions } | { machine: MachineCode } | { wait: WaitOptions }): Promise<Result | { failed: string } | null>;
};

type Landing = Extract<RepositoryChange, { kind: "forward-branch" | "merge-into-branch" | "merge-pull-request" }>;

// A commit brought together with the newest head of the branch.
type Combined = {
  // What was brought together with it: the commit that lands, or what an earlier round made of it.
  candidate: string;
  // Where the branch was.
  head: string;
  // The branch that holds commit until it landed.
  holder: string;
  // Null if it conflicts.
  commit: string | null;
  // What has to pass first. Empty if the result was checked already, and null if the project does not say.
  commands: string[] | null;
  summary: string;
};

const PART = /^-(also-\d+-)?(combine|recheck|mergeable|noticed|required|resolve)-\d+$/;
// If a record is a part of the landing of that step. Both are job/name.
export const isPartOf = (step: string, record: string) => record.startsWith(step) && PART.test(record.slice(step.length));

const hasMoved = ({ refused }: RepositoryChanged) => /not a fast forward|base branch was modified/i.test(refused ?? "");
// What GitHub says while the checks it requires are missing, while it has not noticed a new head, and about a head without
// all of its base. It has no fixed words for any, so its state of the pull request counts too where it tells.
const needsChecks = ({ refused }: RepositoryChanged) => /status check|workflow/i.test(refused ?? "");
const isUnnoticed = ({ refused }: RepositoryChanged) => /head branch was modified|not mergeable/i.test(refused ?? "");
const isOutdated = ({ refused }: RepositoryChanged) => /out of date|not up[ -]to[ -]date/i.test(refused ?? "");

const short = (commit: string) => commit.slice(0, 12);
const holderOf = (...commits: string[]) => `anvil-land/${commits.map(short).join("-")}`;

const repository = z.object({ full_name: z.string() });
const pull = z.object({
  state: z.string(),
  merged: z.boolean(),
  draft: z.boolean().nullish(),
  // behind means that the base wants all of itself in the head, and blocked that something else is missing.
  mergeable_state: z.string(),
  // Without a repository if its fork was deleted.
  head: z.object({ sha: z.string(), ref: z.string(), repo: repository.nullable() }),
  base: z.object({ ref: z.string(), repo: repository }),
});
export const baseOf = async (github: GitHub, number: number) => pull.parse(await github.pullRequest(number)).base.ref;
const refs = z.array(z.object({ ref: z.string(), object: z.object({ sha: z.string() }) }));
const ref = z.object({ object: z.object({ sha: z.string() }) });
const comparison = z.object({ status: z.string() });
const tree = z.object({ tree: z.array(z.object({ path: z.string(), sha: z.string() })) });
const scripts = z.object({ scripts: z.record(z.string(), z.string()).default({}) });

// The machine installed what the default branch needs, as the project declares it. npm is only needed again for another
// lockfile, and the others do nothing if all is there.
const INSTALLS: [lockfile: string, install: string][] = [
  ["package-lock.json", "{ [ -d node_modules ] && git diff --quiet $from HEAD -- package-lock.json; } || npm ci --ignore-scripts --prefer-offline --no-audit --no-fund"],
  ["pnpm-lock.yaml", "pnpm install --frozen-lockfile"],
  ["bun.lock", "bun install --frozen-lockfile"],
  ["bun.lockb", "bun install --frozen-lockfile"],
  ["yarn.lock", "npx --yes yarn install --frozen-lockfile"],
];
const CHECKS = ["check", "typecheck", "lint", "build"];

// The commands that check a commit of the branch holder on a machine, from the scripts of the package.json that at has.
export async function checksOf(github: Pick<GitHub, "read">, at: string, { commit, holder }: { commit: string; holder: string }) {
  const files = new Map(tree.parse(await github.read(`git/trees/${at}`)).tree.map(({ path, sha }) => [path, sha]));
  const file = files.get("package.json");
  if (!file) return null;
  const { content } = z.object({ content: z.string() }).parse(await github.read(`git/blobs/${file}`));
  let declared: Record<string, string>;
  try {
    ({ scripts: declared } = scripts.parse(JSON.parse(Buffer.from(content, "base64").toString("utf8"))));
  } catch {
    return null;
  }
  const checks = CHECKS.filter((name) => Object.hasOwn(declared, name));
  if (!checks.length) return null;
  const install = INSTALLS.find(([lockfile]) => files.has(lockfile))?.[1] ?? "npm install --no-audit --no-fund";
  return [`from=$(git rev-parse HEAD) && git fetch --quiet origin ${holder} && git checkout --quiet --detach ${commit} && { ${install}; }`, ...checks.map((name) => `npm run ${name}`)];
}

// Only a command that failed says something about the commit. A machine that broke does not.
const whyNot = (failed: string) => /^Thread \S+ failed: (Step \d+ failed: [^]*)$/.exec(failed)?.[1];

const prompt = (branch: string, commit: string, why: string) =>
  [
    `You put a commit on top of ${branch}, which moved meanwhile, as one step of a flow.`,
    why,
    `Your branch starts at the newest ${branch}. Merge commit ${commit} into it. It is in this clone, on origin/${holderOf(commit)}.`,
    "Resolve what conflicts so that what both sides meant to do still works. Then run the checks of the project, with the types, the lint and the build if it has them, fix only what the merge broke, and commit.",
    `If a check fails for a reason that is not the merge, such as one that also fails on ${branch} alone, do not commit and say why.`,
    "Do not push and do not open a pull request. The flow does that.",
  ].join("\n\n");

// The one way a flow puts a commit on a branch that others move too. It runs here and not in the helpers, so it also works
// for the recipes that were saved with older ones, whatever they call their step. When the branch moved, the commit is
// merged with its newest head away from the branch, the result is checked on a machine, and the branch is forwarded to
// exactly that. This only works while the branch did not move again, and else it starts over. A thread solves conflicts
// and what fails together, and its commit lands the same way. A pull request is always merged by GitHub, if anvil can write
// its branch. Returns null while a machine, a thread or a required check works.
export async function land(github: GitHub, change: Landing, parts: Parts): Promise<RepositoryChanged | null> {
  const { kind, commit } = change;
  const request = kind === "merge-pull-request" ? pull.parse(await github.pullRequest(change.number)) : null;
  const branch = kind === "merge-pull-request" ? request!.base.ref : change.branch;

  const headOf = async () => ref.parse(await github.read(`git/ref/heads/${branch}`)).object.sha;
  const compare = async (head: string, other: string) => comparison.parse(await github.read(`compare/${head}...${other}?per_page=1`)).status;
  const contains = async (head: string, other: string) => ["identical", "behind"].includes(await compare(head, other));
  const moved: RepositoryChanged = { commit: null, pullRequestUrl: null, refused: "Update is not a fast forward" };

  // Holds what a landing put on the branch of the pull request. A relaunch has no records, and knows it by this.
  const marker = `${holderOf(commit)}-pull`;
  const markedAt = async () => refs.parse(await github.read(`git/matching-refs/heads/${marker}`)).find((other) => other.ref === `refs/heads/${marker}`)?.object.sha;
  const isOurs = async (head: string) => {
    const marked = await markedAt();
    return Boolean(marked && (await contains(marked, head)) && (await contains(head, commit)));
  };
  // What lands can already be there: another landing was first, or there was nothing to add. That is a landing too, of the
  // commit that the branch has now.
  const alreadyThere = async (): Promise<RepositoryChanged | null> => {
    const head = await headOf();
    return (await contains(head, commit)) ? { ...moved, commit: head, refused: null } : null;
  };
  const isNew = !parts.has(`${parts.step}-combine-1`) && !parts.has(`${parts.step}-resolve-1`);

  let candidate = commit;
  if (request) {
    const { state, merged, draft, head } = request;
    // A landing that stopped before it was stored can have merged it at another head.
    const goesOn = head.sha === commit ? state === "open" : merged ? await contains(await headOf(), commit) : state === "open" && (await isOurs(head.sha));
    // GitHub says why not, or that it was merged before.
    if (draft || !goesOn) {
      const landed = await github.change(change);
      return landed.refused ? ((await alreadyThere()) ?? landed) : landed;
    }
    if (isNew && !merged) candidate = head.sha;
  }

  const scratch = new Set<string>();
  // They have the work of threads, which only is somewhere else once it landed.
  const work = new Set<string>(request ? [marker] : []);
  const clean = async (landed: boolean) => {
    for (const name of landed ? [...scratch, ...work] : scratch) await github.change({ kind: "delete-branch", branch: name });
  };
  const stop = async (why: string): Promise<never> => {
    await clean(false);
    throw new Error(why);
  };

  // Brings it together with the branch, without touching the branch.
  async function combine(): Promise<Combined> {
    const head = await headOf();
    const holder = holderOf(head, candidate);
    const status = await compare(head, candidate);
    if (status === "identical" || status === "behind") return { candidate, head, holder, commit: head, commands: [], summary: `${branch} already has it` };
    // It has all of the branch, so a merge changes no file.
    const isCurrent = status === "ahead";
    const merges = !isCurrent || kind === "merge-into-branch";
    // A pass that stopped in the middle can have left one.
    await github.change({ kind: "delete-branch", branch: holder });
    await github.change({ kind: "create-branch", branch: holder, commit: merges ? head : candidate });
    const merged = merges ? await github.change({ kind: "merge-into-branch", branch: holder, commit: candidate }) : null;
    if (merged?.refused) return { candidate, head, holder, commit: null, commands: null, summary: `${branch} moved and conflicts with this work` };
    const combined = merged?.commit ?? candidate;
    const at = `${short(combined)}, on top of ${short(head)}`;
    if (isCurrent && candidate === commit) return { candidate, head, holder, commit: combined, commands: [], summary: `Merged as ${at}` };
    const commands = await checksOf(github, combined, { commit: combined, holder });
    // If the project names none, the thread that made it ran what there is.
    return { candidate, head, holder, commit: combined, commands: commands ?? (isCurrent ? [] : null), summary: `${branch} moved. Brought together as ${at}` };
  }

  // Puts what was checked on the branch of the pull request. False if GitHub does not let anvil write it.
  async function moveHead({ head, base }: NonNullable<typeof request>, checked: string) {
    if (head.repo?.full_name !== base.repo.full_name) return false;
    const marked = await github.change({ kind: "forward-branch", branch: marker, commit: checked });
    if (marked.refused) {
      await github.change({ kind: "delete-branch", branch: marker });
      await github.change({ kind: "create-branch", branch: marker, commit: checked });
    }
    if ((await github.change({ kind: "forward-branch", branch: head.ref, commit: checked })).refused) return false;
    head.sha = checked;
    return true;
  }

  // Only works while the branch is at head, which checked was made from. Null while GitHub waits for its own checks.
  async function finish(head: string, checked: string, named: (part: string) => string): Promise<RepositoryChanged | { broken: string } | null> {
    const forward = () => github.change({ kind: "forward-branch", branch, commit: checked });
    if (kind !== "merge-pull-request" || !request) return forward();
    if ((await headOf()) !== head) return moved;
    const { number } = change;
    const waitFor = (part: string, match: Record<string, string> = {}) =>
      parts.run(named(part), { wait: { event: "github.checks", match: { sha: request.head.sha, pull: String(number), ...match } } });
    // GitHub closes it as merged when its commits arrive another way.
    const put = () => moveHead(request, checked);
    const merge = async () => {
      const landed = await github.change({ ...change, commit: request.head.sha });
      return landed.refused && (await headOf()) !== head ? moved : landed;
    };
    const stateNow = async () => pull.parse(await github.pullRequest(number)).mergeable_state;

    // What only needed a merge is merged by GitHub, which makes the same files. What a thread made has to get there first,
    // and so does the merge if it was already put there and GitHub has not noticed.
    const isThere = request.head.sha === checked || (request.head.sha === candidate && (await markedAt()) !== checked);
    if (!isThere && !(await put())) return forward();
    let landed = await merge();
    if (!landed.refused || hasMoved(landed)) return landed;
    if (request.head.sha !== checked) {
      // A base can want all of itself in the head, and take only what its own checks passed for.
      const state = isOutdated(landed) ? "behind" : await stateNow();
      if (state === "unknown" && !(await waitFor("mergeable", { known: "true" }))) return null;
      if (state !== "behind" && (request.head.sha === commit || !needsChecks(landed))) return landed;
      if (!(await put())) return forward();
      landed = await merge();
      if (!landed.refused || hasMoved(landed)) return landed;
    }
    if (checked === commit) return landed;
    const isNoticed = needsChecks(landed) || !(isUnnoticed(landed) || isOutdated(landed) || (await stateNow()) === "unknown");
    if (isNoticed && !needsChecks(landed)) return landed;
    const waited = await (isNoticed ? waitFor("required") : waitFor("noticed", { known: "true" }));
    if (!waited) return null;
    if ("failed" in waited) return stop(waited.failed);
    return waited.outputs.passed === false ? { broken: String(waited.outputs.feedback ?? waited.outputs.summary) } : landed;
  }

  // Most of the time the branch did not move.
  async function direct() {
    if (kind === "forward-branch") return github.change(change);
    const isCurrent = async () => (await compare(await headOf(), commit)) === "ahead";
    if (request?.head.sha !== commit || !(await isCurrent())) return moved;
    const landed = await github.change(change);
    return landed.refused && !(await isCurrent()) ? moved : landed;
  }

  for (let round = 1; ; round++) {
    const named = (part: string, of = round) => `${parts.step}-${part}-${of}`;
    const wasAsked = parts.has(named("resolve"));
    if (round === 1 && isNew) {
      const landed = await direct();
      if (!hasMoved(landed)) return landed.refused ? ((await alreadyThere()) ?? landed) : landed;
    }
    // A round of a run from before there were rechecks only has its thread.
    const combined = !wasAsked || parts.has(named("combine")) ? ((await parts.keep(named("combine"), combine)) as Combined) : null;
    if (combined) {
      scratch.add(combined.holder);
      candidate = combined.candidate;
    }
    // Once it is on the branch of the pull request, whatever comes next has to contain it.
    if (combined?.commit && request?.head.sha === combined.commit) candidate = combined.commit;

    let why = "";
    if (combined && !wasAsked) {
      const { head, commit: together, commands } = combined;
      // The branch moved again after this round.
      if (parts.has(named("combine", round + 1))) continue;
      if (!together) why = "It conflicts with what is there now.";
      else if (!commands) why = "The project names no checks that run without an agent, so you check the result.";
      else {
        const checked = commands.length ? await parts.run(named("recheck"), { machine: { runsOn: "ec2-small", setup: [], commands, artifacts: [] } }) : "passed";
        if (!checked) return null;
        if (checked !== "passed" && "failed" in checked) {
          const failed = whyNot(checked.failed) ?? (await stop(checked.failed));
          why = `They merge without a conflict, but the result does not pass the checks:\n\n${failed}`;
        } else {
          const landed = together === head ? { ...moved, commit: head, refused: null } : await finish(head, together, named);
          if (!landed) return null;
          if (request?.head.sha === together) candidate = together;
          if (!("broken" in landed)) {
            if (hasMoved(landed)) continue;
            await clean(!landed.refused);
            return landed;
          }
          why = `They merge without a conflict, but the result does not pass the checks of the pull request:\n\n${landed.broken}`;
        }
      }
      // Keeps the commit in the clone of the thread, whatever happens to the branch it came from.
      await github.change({ kind: "create-branch", branch: holderOf(candidate), commit: candidate });
    }
    scratch.add(holderOf(candidate));
    // The thread got this one if its checks failed on the branch of the pull request, which can be further by now.
    if (request && combined?.commit) scratch.add(holderOf(combined.commit));

    const thread = { title: `Bring it together with ${branch}`, access: "write" as const, prompt: prompt(branch, candidate, why) };
    const resolved = await parts.run(named("resolve"), { thread });
    if (!resolved) return null;
    if ("failed" in resolved) return stop(resolved.failed);
    const delivery = (resolved.outputs.delivery ?? {}) as { status?: string; branch?: string; commit?: string; message?: string };
    if (delivery.status !== "published" || !delivery.branch || !delivery.commit) {
      // Nothing was left to merge if the branch got the commit meanwhile.
      const there = await alreadyThere();
      if (there) {
        await clean(true);
        return there;
      }
      return stop(`Thread ${resolved.thread_id} pushed nothing: ${delivery.message ?? resolved.response ?? "it made no commit"}`);
    }
    work.add(delivery.branch);
    candidate = delivery.commit;
  }
}
