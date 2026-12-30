import { z } from "zod";
import type { Result } from "./engine.js";
import type { Actions, GitHub } from "./tools.js";

const delivery = z.object({ status: z.literal("published"), branch: z.string(), commit: z.string() });
const ref = z.object({ ref: z.string(), object: z.object({ sha: z.string() }) });
const short = (commit: string) => commit.slice(0, 12);

export function pushed({ thread_id, outputs }: Result) {
  const found = delivery.safeParse(outputs.delivery);
  if (found.success) return found.data;
  const { message } = z.object({ message: z.string() }).catch({ message: "it made no commit" }).parse(outputs.delivery);
  throw new Error(`Thread ${thread_id} pushed nothing: ${message}`);
}

const headOf = async (github: GitHub, branch: string) =>
  ref.parse(await github.read(`git/ref/heads/${branch}`)).object.sha;

export async function openPr(
  { step }: Pick<Actions, "step">,
  { branch, base, title, body }: { branch: string; base?: string; title: string; body: string },
) {
  return step("open-pr", async ({ github }) => {
    const target = base ?? (await github.defaultBranch());
    const { pullRequestUrl } = await github.change({ kind: "open-pull-request", branch, base: target, title, body });
    return { outputs: { url: pullRequestUrl, number: Number(pullRequestUrl?.split("/").at(-1)), branch, base: target } };
  });
}

export async function mergePr({ step }: Pick<Actions, "step">, { pr, commit }: { pr: Result; commit: string }) {
  return step("merge-pr", async ({ github }) => {
    const { number, branch } = z.object({ number: z.number(), branch: z.string() }).parse(pr.outputs);
    const merged = await github.change({ kind: "merge-pull-request", number, commit });
    if (merged.refused) throw new Error(`GitHub did not merge the pull request: ${merged.refused}`);
    await github.change({ kind: "delete-branch", branch });
    return { outputs: { ...pr.outputs, merged: true, commit: merged.commit } };
  });
}

export async function pushMain({ step }: Pick<Actions, "step">, { commit }: { commit: string }) {
  return step("push-main", async ({ github }) => {
    const branch = await github.defaultBranch();
    const { refused } = await github.change({ kind: "forward-branch", branch, commit });
    if (refused) throw new Error(`${branch} did not take the commit: ${refused}`);
    return { outputs: { branch, commit } };
  });
}

// CI of most projects runs on pull requests, so what has to be checked gets one of its own. Deleting the branch closes it.
async function stageCommit(github: GitHub, { commit, base }: { commit: string; base: string }) {
  const branch = `anvil-staging/${short(commit)}`;
  await github.change({ kind: "create-branch", branch, commit });
  const { pullRequestUrl } = await github.change({
    kind: "open-pull-request",
    branch,
    base,
    title: `Check ${short(commit)} before it goes to ${base}`,
    body: "anvil opened this only to run CI, and closes it by itself.",
  });
  return { branch, url: pullRequestUrl };
}

export async function checkCommit(
  { step, wait }: Pick<Actions, "step" | "wait">,
  { commit, base }: { commit: string; base?: string },
) {
  const { outputs: staged } = await step("stage-commit", async ({ github }) => ({
    outputs: { commit, ...(await stageCommit(github, { commit, base: base ?? (await github.defaultBranch()) })) },
  }));
  const ci = await wait("ci", { event: "github.checks", match: { sha: commit } });
  await discard({ step }, { name: "unstage-commit", branches: [String(staged.branch)] });
  if (ci.outputs.conclusion !== "success") throw new Error(`CI did not pass for ${commit}:\n${ci.outputs.summary}`);
}

// Deletes branches that only carried work from one step to the next. Their pull requests close with them.
export async function discard({ step }: Pick<Actions, "step">, { name = "discard", branches }: { name?: string; branches: string[] }) {
  return step(name, async ({ github }) => {
    for (const branch of branches) await github.change({ kind: "delete-branch", branch });
    return { outputs: { deleted: branches } };
  });
}

// The queue is a list of branches in the repository, one for each commit, in the order they arrived.
const queueOf = (target: string) => `anvil-queue/${target}/`;

async function queued(github: GitHub, target: string) {
  const refs = z.array(ref).parse(await github.read(`git/matching-refs/heads/${queueOf(target)}`));
  return refs
    .map((entry) => ({ branch: entry.ref.replace("refs/heads/", ""), commit: entry.object.sha }))
    .filter(({ branch }) => !branch.slice(queueOf(target).length).includes("/"))
    .sort((a, b) => a.branch.localeCompare(b.branch));
}

export async function enqueue({ step }: Pick<Actions, "step">, { commit, target }: { commit: string; target?: string }) {
  return step("enqueue", async ({ github }) => {
    const base = target ?? (await github.defaultBranch());
    const known = (await queued(github, base)).find((entry) => entry.commit === commit);
    const branch = known?.branch ?? `${queueOf(base)}${Date.now()}-${short(commit)}`;
    if (!known) await github.change({ kind: "create-branch", branch, commit });
    return { outputs: { target: base, branch, commit } };
  });
}

const entry = z.object({ branch: z.string(), commit: z.string() });
const stage = z.object({
  target: z.string(),
  commit: z.string().nullable(),
  staging: z.object({ branch: z.string(), url: z.string().nullable() }).nullable(),
  group: z.array(entry),
  rejected: z.array(entry.extend({ reason: z.string() })),
});
type Stage = z.output<typeof stage>;

async function stageGroup(github: GitHub, given: string | undefined, size: number): Promise<Stage> {
  const target = given ?? (await github.defaultBranch());
  const nothing: Stage = { target, commit: null, staging: null, group: [], rejected: [] };
  const entries = (await queued(github, target)).slice(0, size);
  const [first] = entries;
  if (!first) return nothing;

  const head = await headOf(github, target);
  const work = `anvil-work/${short(head)}-${short(first.commit)}`;
  await github.change({ kind: "delete-branch", branch: work });
  await github.change({ kind: "create-branch", branch: work, commit: head });
  const group: Stage["group"] = [];
  const rejected: Stage["rejected"] = [];
  let commit = head;
  for (const next of entries) {
    const merged = await github.change({ kind: "merge-into-branch", branch: work, commit: next.commit });
    if (merged.commit === commit) {
      rejected.push({ ...next, reason: "The target already has it" });
      await github.change({ kind: "delete-branch", branch: next.branch });
    } else if (merged.commit) {
      group.push(next);
      commit = merged.commit;
    } else if (group.length) {
      // It conflicts with the group and not with the target, so it gets its own turn after this one.
      break;
    } else {
      rejected.push({ ...next, reason: merged.refused ?? "It could not be merged" });
      await github.change({ kind: "delete-branch", branch: next.branch });
    }
  }
  const staging = group.length ? await stageCommit(github, { commit, base: target }) : null;
  await github.change({ kind: "delete-branch", branch: work });
  return { target, commit: staging && commit, staging, group, rejected };
}

// Merges up to max commits together, checks them once, and moves the target to exactly what was checked.
export async function mergeQueue(
  { step, wait }: Pick<Actions, "step" | "wait">,
  { target, max }: { target?: string; max: number },
) {
  const landed: Stage["group"] = [];
  const rejected: Stage["rejected"] = [];
  let size = max;
  for (let round = 1; ; round++) {
    const staged = stage.parse(
      (await step(`stage-${round}`, async ({ github }) => ({ outputs: await stageGroup(github, target, size) }))).outputs,
    );
    rejected.push(...staged.rejected);
    const { commit, staging, group } = staged;
    if (!commit || !staging) {
      if (staged.rejected.length) continue;
      return { outputs: { target: staged.target, rounds: round - 1, landed, rejected } };
    }

    const ci = await wait(`ci-${round}`, { event: "github.checks", match: { sha: commit } });
    const passed = ci.outputs.conclusion === "success";
    const reject = !passed && group.length === 1;
    const settled = await step(`settle-${round}`, async ({ github }) => {
      const moved = passed
        ? (await github.change({ kind: "forward-branch", branch: staged.target, commit })).refused
        : null;
      if (reject || (passed && !moved)) {
        for (const { branch } of group) await github.change({ kind: "delete-branch", branch });
      }
      await github.change({ kind: "delete-branch", branch: staging.branch });
      return { outputs: { result: moved ? "moved" : passed ? "landed" : reject ? "rejected" : "split", commit } };
    });
    if (settled.outputs.result === "landed") landed.push(...group);
    if (reject) rejected.push(...group.map((item) => ({ ...item, reason: `CI failed: ${ci.outputs.summary}` })));
    size = settled.outputs.result === "split" ? Math.ceil(group.length / 2) : max;
  }
}
