import { chmod, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { COMMITTER } from "@anvil/git";
import type { DeliveryConflict } from "@anvil/protocol";
import { shell } from "../lifecycle/run-as.js";
import { git, type Identity } from "./git.js";
import { removeSandboxLeftovers } from "./workspace.js";

// Only there while the commits are being put on top of it.
const LATEST = "refs/anvil/latest";
const SETTINGS = [...COMMITTER, "-c", "core.editor=true", "-c", "merge.conflictStyle=zdiff3"];
const SHOWN = 20_000;

// What the agent has to solve before the next commit can follow.
export type Stop = { files: string[]; replayed: string; theirs: string; shown: string };

const short = (text: string) => (text.length > SHOWN ? `${text.slice(0, SHOWN)}\n[cut, read the files for the rest]` : text);

const list = (text: string) => text.split("\0").filter(Boolean);

// The token never enters the workspace: its Git settings belong to the agent, and could send it anywhere.
export async function fetchLatest(directory: string, branch: string, from: DeliveryConflict["repository"], user: Identity, stateDirectory: string) {
  const place = await mkdtemp(join(stateDirectory, "latest-"));
  try {
    await chmod(place, 0o711);
    const own = join(place, "repository.git");
    const bundle = join(place, "latest.bundle");
    await git(place, ["init", "--quiet", "--bare", own]);
    await git(own, ["fetch", "--quiet", "--no-tags", from.cloneUrl, `+refs/heads/${branch}:${LATEST}`], undefined, from.token);
    await git(own, ["bundle", "create", "--quiet", bundle, LATEST]);
    await chmod(bundle, 0o644);
    const commit = await git(directory, ["rev-parse", "HEAD"], user);
    await git(directory, ["fetch", "--quiet", "--no-tags", bundle, `+${LATEST}:${LATEST}`], user);
    return commit;
  } finally {
    await rm(place, { recursive: true, force: true });
  }
}

export const latestOf = (directory: string, user: Identity) => git(directory, ["rev-parse", LATEST], user);

async function ongoing(directory: string, user: Identity) {
  const script = "if [ -d .git/rebase-merge ]; then echo rebase; elif [ -f .git/MERGE_HEAD ]; then echo merge; fi";
  return (await shell({ dir: directory, user }, script)).trim() as "rebase" | "merge" | "";
}

const isOnTop = (directory: string, user: Identity) =>
  git(directory, ["merge-base", "--is-ancestor", LATEST, "HEAD"], user).then(
    () => true,
    () => false,
  );

async function describe(directory: string, user: Identity, files: string[]): Promise<Stop> {
  const replayed = (await ongoing(directory, user)) === "merge" ? "HEAD" : "REBASE_HEAD";
  const [commit, theirs, status, diff] = await Promise.all([
    git(directory, ["log", "-1", "--format=%h %s", replayed], user),
    git(directory, ["--literal-pathspecs", "log", "--format=%h %s", `${replayed}..${LATEST}`, "--", ...files], user),
    git(directory, ["--literal-pathspecs", "status", "--short", "--", ...files], user),
    git(directory, ["--literal-pathspecs", "diff", "--", ...files], user),
  ]);
  return { files, replayed: commit, theirs: short(theirs), shown: short(`${status}\n\n${diff}`) };
}

// Goes on until the commits conflict again, or are on top of the latest default branch. `asked` are the files the agent
// was just asked to solve: with a marker left in one of them it is not solved yet.
export async function catchUp(directory: string, user: Identity, asked: string[]): Promise<Stop | null> {
  const doing = await ongoing(directory, user);
  let next: string[];
  if (doing) {
    const marked = list(await shell({ dir: directory, user }, `for path; do grep -lZE '^(<{7}|>{7}) ' -- "$path" 2> /dev/null || true; done`, ...asked));
    if (marked.length) return describe(directory, user, marked);
    await removeSandboxLeftovers(directory, user);
    await git(directory, ["add", "--all"], user);
    next = doing === "merge" ? ["commit", "--quiet", "--no-edit"] : ["rebase", "--continue"];
  } else {
    if (await isOnTop(directory, user)) return null;
    // A rebase drops merge commits, and with them what was resolved there.
    const merges = await git(directory, ["rev-list", "--merges", "--max-count=1", `${LATEST}..HEAD`], user);
    next = merges ? ["merge", "--quiet", "-m", "chore: merge the latest default branch", LATEST] : ["rebase", "--quiet", LATEST];
  }
  try {
    await git(directory, [...SETTINGS, ...next], user);
  } catch (error) {
    const files = list(await git(directory, ["diff", "--name-only", "--diff-filter=U", "-z"], user));
    if (!files.length) throw error;
    return describe(directory, user, files);
  }
  if (!(await isOnTop(directory, user))) throw new Error("The commits are not on top of the default branch");
  return null;
}

export async function abandon(directory: string, user: Identity) {
  const doing = await ongoing(directory, user);
  const ours = await git(directory, ["for-each-ref", "--format=%(refname)", LATEST], user);
  if (!ours) return;
  if (doing) await git(directory, [doing, "--abort"], user);
  await git(directory, ["update-ref", "-d", LATEST], user);
}

// Back to the commits as they were before.
export async function restore(directory: string, commit: string, user: Identity) {
  await abandon(directory, user);
  await git(directory, ["reset", "--quiet", "--hard", commit], user);
}
