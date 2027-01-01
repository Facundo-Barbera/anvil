import { createWriteStream } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { COMMITTER } from "@anvil/git";
import { RepositoryError, type Published, type PublishRequest } from "@anvil/protocol";
import type { GitHubApp } from "./app";
import { git } from "./git";

const HEADER_LIMIT = 64 * 1024;
const REASON_LIMIT = 500;
const LATEST = "refs/latest/branch";

async function download(url: string, file: string) {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new RepositoryError("invalid_input", "The saved commits could not be read");
  }
  await pipeline(Readable.fromWeb(response.body as ReadableStream), createWriteStream(file));
}

async function prerequisites(bundle: string) {
  const file = await open(bundle);
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(HEADER_LIMIT), 0, HEADER_LIMIT, 0);
    const text = buffer.toString("latin1", 0, bytesRead);
    const end = text.indexOf("\n\n");
    if (!text.startsWith("# v2 git bundle\n") || end === -1) {
      throw new RepositoryError("invalid_input", "The saved commits are not a valid bundle");
    }
    return [...text.slice(0, end).matchAll(/^-([0-9a-f]{40})/gm)].map((match) => match[1]);
  } finally {
    await file.close();
  }
}

const succeeds = (work: Promise<unknown>) =>
  work.then(
    () => true,
    () => false,
  );

export async function requireBranchName(branch: string) {
  const ref = `refs/heads/${branch}`;
  if (await succeeds(git(tmpdir(), ["check-ref-format", ref]))) return ref;
  throw new RepositoryError("branch_not_allowed", "The branch name is not valid");
}

type Push = { app: GitHubApp; request: PublishRequest; token: string };

async function withCommits<T>(
  { app, request, token }: Push,
  history: string[],
  task: (repository: string, remote: string) => Promise<T>,
) {
  const directory = await mkdtemp(join(tmpdir(), "publish-"));
  try {
    const bundle = join(directory, "commits.bundle");
    const repository = join(directory, "repository.git");
    const remote = app.cloneUrl(request.repository);

    await download(request.bundleUrl, bundle);
    const needed = await prerequisites(bundle);
    await git(directory, ["init", "--quiet", "--bare", repository]);
    if (needed.length > 0) {
      await git(repository, ["fetch", "--quiet", "--no-tags", ...history, remote, ...needed], token);
    }
    await git(repository, ["fetch", "--quiet", "--no-tags", bundle, "+HEAD:refs/bundle/head"]);

    const included = await git(repository, ["cat-file", "-t", request.commit]).catch(() => null);
    if (included !== "commit") {
      throw new RepositoryError("invalid_input", "The commit is not in the saved commits");
    }
    return await task(repository, remote);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function refusal({ stderr = "" }: { stderr?: string }) {
  const lines = stderr.split("\n").filter((line) => !/^(To |hint:|error: failed to push)/.test(line));
  const reason = lines.join(" ").replace(/(\s|remote:)+/g, " ").trim();
  return new RepositoryError("push_rejected", `The push failed: ${reason.slice(0, REASON_LIMIT) || "git gave no reason"}`);
}

const pushCommit = (repository: string, remote: string, commit: string, ref: string, token: string, force = false) =>
  git(repository, ["push", "--quiet", remote, `${force ? "+" : ""}${commit}:${ref}`], token).catch((error) => {
    throw refusal(error);
  });

const isBehind = (error: unknown) => error instanceof RepositoryError && error.message.includes("! [rejected]");

// Most branches are new or only get more commits, which needs no history.
async function pushBranch(push: Push, ref: string) {
  const { commit, branch } = push.request;
  try {
    return await withCommits(push, ["--depth=1"], async (repository, remote) => {
      await pushCommit(repository, remote, commit, ref, push.token);
      return { branch, commit };
    });
  } catch (error) {
    if (!isBehind(error)) throw error;
    return pushOnTop(push, ref, false);
  }
}

// The files that a merge would leave in conflict, which it names after the tree it wrote.
const mergeConflicts = (worktree: string) =>
  git(worktree, ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", LATEST, "HEAD"]).then(
    () => [],
    ({ code, stdout }: { code?: unknown; stdout?: string }) => (code === 1 && stdout ? stdout.split("\0").slice(1).filter(Boolean) : []),
  );

type Problem = { reason: string; files: string[] };

const isOnTop = (worktree: string) => succeeds(git(worktree, ["merge-base", "--is-ancestor", LATEST, "HEAD"]));

// Whether the commits are those of the branch written again, such as by an agent that put them on top of a newer default
// branch in a later turn. A commit keeps its author and their date through a rebase or an amend.
async function rewritesBranch(worktree: string) {
  const authored = async (range: string) =>
    (await git(worktree, ["log", "--no-merges", "--format=%at %ae %an", range])).split("\n").filter(Boolean);
  const ours = new Set(await authored("HEAD"));
  const replaced = await authored(`HEAD..${LATEST}`);
  return replaced.length > 0 && replaced.every((commit) => ours.has(commit));
}

// Returns why the commits cannot go on top of the latest commit of the branch, or null when they now do.
async function rebase(worktree: string): Promise<Problem | null> {
  if (await isOnTop(worktree)) return null;
  // A rebase drops merge commits, and with them what was resolved there.
  if (await git(worktree, ["rev-list", "--merges", "--max-count=1", `${LATEST}..HEAD`])) {
    return { reason: "the commits include a merge", files: await mergeConflicts(worktree) };
  }
  try {
    await git(worktree, [...COMMITTER, "rebase", "--quiet", LATEST]);
    return null;
  } catch (error) {
    const files = (await git(worktree, ["diff", "--name-only", "--diff-filter=U", "-z"])).split("\0").filter(Boolean);
    if (!files.length) throw error;
    return { reason: `conflict in ${files.join(", ")}`, files };
  }
}

async function pushOnTop(push: Push, ref: string, isDefault: boolean): Promise<Omit<Published, "pullRequestUrl">> {
  const { token, request } = push;
  const { commit, branch, fallbackBranch } = request;
  const fallback = fallbackBranch ? await requireBranchName(fallbackBranch) : null;
  return withCommits(push, [], async (repository, remote) => {
    const worktree = `${repository}.work`;
    await git(repository, ["worktree", "add", "--quiet", "--detach", worktree, commit]);

    const latest = async () => {
      await git(repository, ["fetch", "--quiet", "--no-tags", remote, `+${ref}:${LATEST}`], token);
      return git(repository, ["rev-parse", LATEST]);
    };
    for (let onto = await latest(); ; ) {
      // Replayed on their earlier versions they would conflict with themselves, so the branch is joined as it was, with
      // the files as the thread left them.
      if (!isDefault && !(await isOnTop(worktree)) && (await rewritesBranch(worktree))) {
        await git(worktree, [...COMMITTER, "merge", "--quiet", "--strategy=ours", "-m", `chore: continue ${branch} with its commits written again`, LATEST]);
      }
      const problem = await rebase(worktree);
      if (problem) {
        const { reason, files } = problem;
        // The branch is the thread's own or only for this commit, and an earlier turn may have left commits there that were
        // rebased since.
        if (fallback) await pushCommit(repository, remote, commit, fallback, token, true);
        return {
          branch: fallbackBranch ?? branch,
          commit,
          code: "rebase_conflict",
          message: `${branch} moved: ${reason}.${fallback ? ` The commits are on ${fallbackBranch} instead.` : ""}`,
          files,
        };
      }
      const rebased = await git(worktree, ["rev-parse", "HEAD"]);
      try {
        await pushCommit(repository, remote, rebased, ref, token);
        return { branch, commit: rebased };
      } catch (error) {
        // Somebody else was faster, however often. Any other refusal would only come again.
        const moved = await latest();
        if (moved === onto) throw error;
        onto = moved;
      }
    }
  });
}

export async function publish(app: GitHubApp, request: PublishRequest): Promise<Published> {
  const { caller, repository, branch, pullRequest, toDefault } = request;
  const ref = await requireBranchName(branch);

  const { base, ...pushed } = await app.withToken(caller, repository, { contents: "write", workflows: "write" }, async (token) => {
    const defaultBranch = await app.defaultBranch(repository, token);
    const base = pullRequest?.base ?? defaultBranch;
    const push = { app, request, token };
    if (branch === defaultBranch && toDefault && !pullRequest) {
      return { base, ...(await pushOnTop(push, ref, true)) };
    }
    if (branch === defaultBranch || (pullRequest && branch === base)) {
      throw new RepositoryError(
        "branch_not_allowed",
        "Work is pushed to the default branch only without a pull request and if the project's owner allows it, and never to a base branch",
      );
    }
    return { base, ...(await pushBranch(push, ref)) };
  });
  if (!pullRequest || pushed.code) return { ...pushed, pullRequestUrl: null };

  const pullRequestUrl = await app.withToken(
    caller,
    repository,
    { contents: "read", pull_requests: "write" },
    (token) => app.openPullRequest(repository, token, { ...pullRequest, head: branch, base }),
  );
  return { ...pushed, pullRequestUrl };
}
