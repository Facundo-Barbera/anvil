import { z } from "zod";
import type { RepositoryChange, RepositoryChanged } from "@anvil/protocol";
import type { Result } from "./engine.js";
import type { MachineCode, Outputs, ThreadOptions } from "./shape.js";
import type { GitHub } from "./tools.js";

// What a landing leaves in the records of its run next to its step, so that each pass goes on where the last one ended.
type Parts = {
  // Of the step that lands.
  step: string;
  has(name: string): boolean;
  // What was stored under that name, or what make returns, which is then stored.
  keep(name: string, make: () => Promise<Outputs>): Promise<Outputs>;
  // Null while it works.
  run(name: string, start: { thread: ThreadOptions } | { machine: MachineCode }): Promise<Result | { failed: string } | null>;
};

type Landing = Extract<RepositoryChange, { kind: "forward-branch" | "merge-into-branch" | "merge-pull-request" }>;

// A commit brought together with the newest head of the branch.
type Combined = {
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

const PART = /^-(also-\d+-)?(combine|recheck|resolve)-\d+$/;
// If a record is a part of the landing of that step. Both are job/name.
export const isPartOf = (step: string, record: string) => record.startsWith(step) && PART.test(record.slice(step.length));

const hasMoved = ({ refused }: RepositoryChanged) => /not a fast forward|base branch was modified/i.test(refused ?? "");

const short = (commit: string) => commit.slice(0, 12);
const holderOf = (...commits: string[]) => `anvil-land/${commits.map(short).join("-")}`;

const pull = z.object({ state: z.string(), draft: z.boolean().nullish(), head: z.object({ sha: z.string() }), base: z.object({ ref: z.string() }) });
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

// The commands that check a commit on a machine, from the scripts of its package.json.
async function checksOf(github: GitHub, commit: string, holder: string) {
  const files = new Map(tree.parse(await github.read(`git/trees/${commit}`)).tree.map(({ path, sha }) => [path, sha]));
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
// and what fails together, and its commit lands the same way. Returns null while a machine or a thread works.
export async function land(github: GitHub, change: Landing, parts: Parts): Promise<RepositoryChanged | null> {
  const { kind, commit } = change;
  let branch: string;
  if (kind === "merge-pull-request") {
    const { state, draft, head, base } = pull.parse(await github.pullRequest(change.number));
    // GitHub says why not, or that it was merged before.
    if (state !== "open" || draft || head.sha !== commit) return github.change(change);
    branch = base.ref;
  } else branch = change.branch;

  const headOf = async () => ref.parse(await github.read(`git/ref/heads/${branch}`)).object.sha;
  const compare = async (head: string, other: string) => comparison.parse(await github.read(`compare/${head}...${other}?per_page=1`)).status;
  const moved: RepositoryChanged = { commit: null, pullRequestUrl: null, refused: "Update is not a fast forward" };

  const used = new Set<string>();
  const clean = async () => {
    for (const name of used) await github.change({ kind: "delete-branch", branch: name });
  };
  const stop = async (why: string): Promise<never> => {
    await clean();
    throw new Error(why);
  };

  let candidate = commit;

  // Brings it together with the branch, without touching the branch.
  async function combine(): Promise<Combined> {
    const head = await headOf();
    const holder = holderOf(head, candidate);
    const status = await compare(head, candidate);
    if (status === "identical" || status === "behind") return { head, holder, commit: head, commands: [], summary: `${branch} already has it` };
    // It has all of the branch, so a merge changes no file.
    const isCurrent = status === "ahead";
    const merges = !isCurrent || kind === "merge-into-branch";
    // A pass that stopped in the middle can have left one.
    await github.change({ kind: "delete-branch", branch: holder });
    await github.change({ kind: "create-branch", branch: holder, commit: merges ? head : candidate });
    const merged = merges ? await github.change({ kind: "merge-into-branch", branch: holder, commit: candidate }) : null;
    if (merged?.refused) return { head, holder, commit: null, commands: null, summary: `${branch} moved and conflicts with this work` };
    const combined = merged?.commit ?? candidate;
    const at = `${short(combined)}, on top of ${short(head)}`;
    if (isCurrent && candidate === commit) return { head, holder, commit: combined, commands: [], summary: `Merged as ${at}` };
    const commands = await checksOf(github, combined, holder);
    // If the project names none, the thread that made it ran what there is.
    return { head, holder, commit: combined, commands: commands ?? (isCurrent ? [] : null), summary: `${branch} moved. Brought together as ${at}` };
  }

  // Only works while the branch is at head, which combined was made from.
  async function forward(head: string, combined: string) {
    // GitHub closes a pull request as merged when its commits arrive another way, as with what a thread made of them.
    if (kind !== "merge-pull-request" || candidate !== commit) return github.change({ kind: "forward-branch", branch, commit: combined });
    return (await headOf()) === head ? github.change(change) : moved;
  }

  // Most of the time the branch did not move.
  async function direct() {
    if (kind === "forward-branch") return github.change(change);
    return kind === "merge-pull-request" && (await compare(await headOf(), commit)) === "ahead" ? github.change(change) : moved;
  }

  for (let round = 1; ; round++) {
    const named = (part: string, of = round) => `${parts.step}-${part}-${of}`;
    const wasAsked = parts.has(named("resolve"));
    if (round === 1 && !wasAsked && !parts.has(named("combine"))) {
      const landed = await direct();
      if (!hasMoved(landed)) return landed;
    }
    // A round of a run from before there were rechecks only has its thread.
    const combined = !wasAsked || parts.has(named("combine")) ? ((await parts.keep(named("combine"), combine)) as Combined) : null;
    if (combined) used.add(combined.holder);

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
        if (checked === "passed" || !("failed" in checked)) {
          const landed: RepositoryChanged = together === head ? { ...moved, commit: head, refused: null } : await forward(head, together);
          if (hasMoved(landed)) continue;
          await clean();
          return landed;
        }
        const failed = whyNot(checked.failed) ?? (await stop(checked.failed));
        why = `They merge without a conflict, but the result does not pass the checks:\n\n${failed}`;
      }
      // Keeps the commit in the clone of the thread, whatever happens to the branch it came from.
      await github.change({ kind: "create-branch", branch: holderOf(candidate), commit: candidate });
    }
    used.add(holderOf(candidate));

    const thread = { title: `Bring it together with ${branch}`, access: "write" as const, prompt: prompt(branch, candidate, why) };
    const resolved = await parts.run(named("resolve"), { thread });
    if (!resolved) return null;
    if ("failed" in resolved) return stop(resolved.failed);
    const delivery = (resolved.outputs.delivery ?? {}) as { status?: string; branch?: string; commit?: string; message?: string };
    if (delivery.status !== "published" || !delivery.branch || !delivery.commit) {
      return stop(`Thread ${resolved.thread_id} pushed nothing: ${delivery.message ?? resolved.response ?? "it made no commit"}`);
    }
    used.add(delivery.branch);
    candidate = delivery.commit;
  }
}
