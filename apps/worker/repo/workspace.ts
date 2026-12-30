import { dirname } from "node:path";
import { COMMITTER } from "@anvil/git";
import type { RepositoryGrant } from "@anvil/protocol";
import { gitToFile } from "../lifecycle/run-as.js";
import { git, type Identity } from "./git.js";

export async function checkout(grant: RepositoryGrant, directory: string, user: Identity, base?: string) {
  await git(dirname(directory), ["clone", "--quiet", "--", grant.cloneUrl, directory], user, grant.token);
  await git(directory, ["remote", "set-url", "--push", "origin", "anvil-delivers-the-commits"], user);
  if (!base) return git(directory, ["rev-parse", "HEAD"], user);

  const present = await git(directory, ["cat-file", "-e", `${base}^{commit}`], user).then(
    () => true,
    () => false,
  );
  if (!present) await git(directory, ["fetch", "--quiet", "origin", base], user, grant.token);
  return base;
}

// Claude Code leaves these empty at the root when it isolates a command, and does not exclude them from Git.
const SANDBOX_STUBS = [
  ".bash_profile",
  ".bashrc",
  ".gitconfig",
  ".idea",
  ".mcp.json",
  ".profile",
  ".ripgreprc",
  ".vscode",
  ".zprofile",
  ".zshrc",
];

async function stageWork(directory: string, user: Identity) {
  await git(directory, ["add", "--all"], user);
  const added = await git(
    directory,
    ["diff", "--cached", "--numstat", "--no-renames", "--diff-filter=A", "--", ...SANDBOX_STUBS],
    user,
  );
  const lines = added.split("\n");
  const stubs = SANDBOX_STUBS.filter((name) => lines.includes(`0\t0\t${name}`));
  if (stubs.length) await git(directory, ["reset", "--quiet", "--", ...stubs], user);
  return Boolean(await git(directory, ["diff", "--cached", "--name-only"], user));
}

export async function saveCommits(
  directory: string,
  base: string,
  message: string,
  bundle: string,
  user: Identity,
) {
  if (await stageWork(directory, user)) {
    await git(directory, [...COMMITTER, "commit", "--quiet", "--no-verify", "-m", message], user);
  }
  const commit = await git(directory, ["rev-parse", "HEAD"], user);
  if (commit === base) return null;

  await gitToFile(
    { dir: directory, user },
    ["bundle", "create", "--quiet", "--version=2", "-", "HEAD", `^${base}`],
    bundle,
  );
  return commit;
}
