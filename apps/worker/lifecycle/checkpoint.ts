import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  git,
  gitLine,
  gitToFile,
  shell,
  tryGit,
  type AgentUser,
  type Repo,
} from "./run-as.js";

export type RepoCheckpoint = {
  path: string;
  tracked: boolean;
  base: string | null;
  worktree: string;
  staged: string | null;
  head: { branch: string | null; commit: string | null };
  branches: Record<string, string>;
  remotes: Record<string, string>;
  shallow: string | null;
  sha256: string;
};

export type LocalCheckpoint = RepoCheckpoint & { bundle: string };

const REF = "refs/anvil/checkpoint";

export type CheckpointPlace = {
  cwd: string;
  gitDir: string;
  user?: AgentUser;
};

const shadowOf = (place: CheckpointPlace) => join(place.gitDir, "shadow.git");

export async function createCheckpoint(
  place: CheckpointPlace,
  base: string | null,
  bundleFor: (index: number) => string,
): Promise<LocalCheckpoint[]> {
  const { user } = place;
  const checkpoints: LocalCheckpoint[] = [];

  const visit = async (path: string) => {
    const dir = join(place.cwd, path);
    const tracked = existsSync(join(dir, ".git"));
    if (!tracked && !existsSync(shadowOf(place))) {
      await git({ dir, user }, ["init", "-q", "--bare", shadowOf(place)]);
    }
    const repo: Repo = tracked
      ? { dir, user }
      : { dir, gitDir: shadowOf(place), user };
    const { checkpoint, nested } = await capture(
      repo,
      path,
      tracked,
      path === "" ? base : null,
      join(place.gitDir, "index"),
      bundleFor(checkpoints.length),
    );
    checkpoints.push(checkpoint);
    for (const child of nested) await visit(join(path, child));
  };

  await visit("");
  return checkpoints;
}

async function capture(
  repo: Repo,
  path: string,
  tracked: boolean,
  requestedBase: string | null,
  index: string,
  bundle: string,
) {
  const gitDir = await gitLine(repo, ["rev-parse", "--absolute-git-dir"]);
  const commonDir = await gitLine(repo, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const commit = await tryGit(repo, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
  const branch = await tryGit(repo, ["symbolic-ref", "-q", "--short", "HEAD"]);
  const base =
    requestedBase &&
    (await tryGit(repo, ["rev-parse", "-q", "--verify", `${requestedBase}^{commit}`]));

  const realIndex = join(gitDir, "index");
  await shell(
    repo,
    'rm -f "$2" "$2.lock"; if [ -f "$1" ]; then cp "$1" "$2"; fi',
    realIndex,
    index,
  );

  const nested = await nestedRepos(repo, index);
  await git(
    repo,
    [
      "add",
      "-A",
      "--",
      ".",
      ...nested.map((child) => `:(exclude,top,literal)${child}`),
    ],
    index,
  );
  const parents = commit ? ["-p", commit] : [];
  const commitTree = async (tree: string, extra: string[] = []) =>
    gitLine(repo, ["commit-tree", tree, ...parents, ...extra, "-m", "anvil checkpoint"]);

  const stagedTree = tracked ? await tryGit(repo, ["write-tree"]) : null;
  const staged = stagedTree ? await commitTree(stagedTree) : null;
  const worktree = await commitTree(
    await gitLine(repo, ["write-tree"], index),
    staged ? ["-p", staged] : [],
  );
  if (!tracked) await shell(repo, 'cp "$1" "$2"', index, realIndex);
  await git(repo, ["update-ref", REF, worktree]);

  await gitToFile(
    repo,
    [
      "bundle",
      "create",
      "-q",
      "-",
      REF,
      "--branches",
      ...(base ? ["--not", base] : []),
    ],
    bundle,
  );

  const shallow = await shell(
    repo,
    'if [ -f "$1" ]; then cat "$1"; fi',
    join(commonDir, "shallow"),
  );
  const checkpoint: LocalCheckpoint = {
    path,
    tracked,
    base,
    worktree,
    staged,
    head: { branch, commit },
    branches: await pairs(repo, [
      "for-each-ref",
      "--format=%(refname:short)%00%(objectname)",
      "refs/heads",
    ]),
    remotes: tracked ? await remotes(repo) : {},
    shallow: shallow || null,
    sha256: await sha256(bundle),
    bundle,
  };
  return { checkpoint, nested };
}

async function nestedRepos(repo: Repo, index: string) {
  const untracked = (
    await git(repo, ["ls-files", "-z", "--others", "--exclude-standard"], index)
  )
    .split("\0")
    .filter((name) => name.endsWith("/"))
    .map((name) => name.slice(0, -1));
  const linked = (await git(repo, ["ls-files", "-z", "--stage"], index))
    .split("\0")
    .filter((line) => line.startsWith("160000 "))
    .map((line) => line.slice(line.indexOf("\t") + 1))
    .filter((name) => existsSync(join(repo.dir, name, ".git")));
  return [...new Set([...untracked, ...linked])];
}

async function pairs(repo: Repo, args: string[]) {
  const lines = (await git(repo, args)).split("\n").filter(Boolean);
  return Object.fromEntries(
    lines.map((line) => line.split("\0") as [string, string]),
  );
}

async function remotes(repo: Repo) {
  const found: Record<string, string> = {};
  const names = (await git(repo, ["remote"])).split("\n").filter(Boolean);
  for (const name of names) {
    const url = await tryGit(repo, ["config", "--get", `remote.${name}.url`]);
    if (url) found[name] = withoutCredentials(url);
  }
  return found;
}

function withoutCredentials(url: string) {
  if (!/^https?:/i.test(url) || !URL.canParse(url)) return url;
  const parsed = new URL(url);
  parsed.username = "";
  parsed.password = "";
  parsed.search = "";
  return parsed.href;
}

export async function restoreCheckpoint(
  place: CheckpointPlace,
  checkpoint: RepoCheckpoint,
  bundle: string,
) {
  const { cwd, user } = place;
  if ((await sha256(bundle)) !== checkpoint.sha256) {
    throw new Error("checkpoint does not match its recorded hash");
  }
  const dir = join(cwd, checkpoint.path);
  await shell({ dir: cwd, user }, 'mkdir -p "$1"', dir);
  const repo: Repo = checkpoint.tracked
    ? { dir, user }
    : { dir, gitDir: shadowOf(place), user };

  if (!checkpoint.tracked) {
    await git({ dir, user }, ["init", "-q", "--bare", shadowOf(place)]);
  } else if (!existsSync(join(dir, ".git"))) {
    await git(repo, ["init", "-q"]);
    if (checkpoint.shallow) {
      await shell(repo, 'printf %s "$1" > .git/shallow', checkpoint.shallow);
    }
  }

  await git(repo, ["bundle", "unbundle", bundle]);
  const { branch, commit } = checkpoint.head;
  if (checkpoint.tracked) {
    for (const [name, target] of Object.entries(checkpoint.branches)) {
      await git(repo, ["update-ref", `refs/heads/${name}`, target]);
    }
    const existing = (await git(repo, ["remote"])).split("\n");
    for (const [name, url] of Object.entries(checkpoint.remotes)) {
      if (!existing.includes(name)) await git(repo, ["remote", "add", name, url]);
    }
  }
  await git(repo, ["update-ref", REF, checkpoint.worktree]);
  await git(repo, ["read-tree", "--reset", "-u", checkpoint.worktree]);
  if (!checkpoint.tracked) return;

  if (branch) await git(repo, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
  else if (commit) await git(repo, ["update-ref", "--no-deref", "HEAD", commit]);
  const staged = checkpoint.staged ?? commit;
  await git(repo, staged ? ["read-tree", staged] : ["read-tree", "--empty"]);
  await tryGit(repo, ["update-index", "-q", "--refresh"]);
}

export async function sha256(path: string) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}
