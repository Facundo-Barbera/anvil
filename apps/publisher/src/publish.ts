import { createWriteStream } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { RepositoryError } from "@anvil/protocol";
import type { GitHubApp } from "./app";
import { git } from "./git";
import type { Published, PublishRequest } from "@anvil/protocol";

const HEADER_LIMIT = 64 * 1024;

async function download(url: string, file: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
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

async function requireBranchName(branch: string) {
  const ref = `refs/heads/${branch}`;
  const valid = await git(tmpdir(), ["check-ref-format", ref]).then(
    () => true,
    () => false,
  );
  if (!valid) throw new RepositoryError("branch_not_allowed", "The branch name is not valid");
  return ref;
}

async function push(app: GitHubApp, request: PublishRequest, ref: string, token: string) {
  const directory = await mkdtemp(join(tmpdir(), "publish-"));
  try {
    const bundle = join(directory, "commits.bundle");
    const repository = join(directory, "repository.git");
    const remote = app.cloneUrl(request.repository);

    await download(request.bundleUrl, bundle);
    const needed = await prerequisites(bundle);
    await git(directory, ["init", "--quiet", "--bare", repository]);
    if (needed.length > 0) {
      await git(repository, ["fetch", "--quiet", "--no-tags", "--depth=1", remote, ...needed], token);
    }
    await git(repository, ["fetch", "--quiet", "--no-tags", bundle, "+HEAD:refs/bundle/head"]);

    const included = await git(repository, ["cat-file", "-t", request.commit]).catch(() => null);
    if (included !== "commit") {
      throw new RepositoryError("invalid_input", "The commit is not in the saved commits");
    }
    await git(repository, ["push", "--quiet", remote, `${request.commit}:${ref}`], token).catch(() => {
      throw new RepositoryError("push_rejected", "GitHub refused the push. Existing history is never overwritten");
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function publish(app: GitHubApp, request: PublishRequest): Promise<Published> {
  const { repository, branch, pullRequest } = request;
  const ref = await requireBranchName(branch);

  const base = await app.withToken(repository, { contents: "write" }, async (token) => {
    const defaultBranch = await app.defaultBranch(repository, token);
    const target = pullRequest?.base ?? defaultBranch;
    if (branch === defaultBranch || (pullRequest && branch === target)) {
      throw new RepositoryError("branch_not_allowed", "Work is never pushed to the default or base branch");
    }
    await push(app, request, ref, token);
    return target;
  });
  if (!pullRequest) return { branch, pullRequestUrl: null };

  const pullRequestUrl = await app.withToken(
    repository,
    { contents: "read", pull_requests: "write" },
    (token) => app.openPullRequest(repository, token, { ...pullRequest, head: branch, base }),
  );
  return { branch, pullRequestUrl };
}
