import { dirname } from "node:path";
import { COMMITTER } from "@anvil/git";
import type { RepositoryGrant } from "@anvil/protocol";
import { gitToFile, git as rawGit, shell } from "../lifecycle/run-as.js";
import { git, type Identity } from "./git.js";

const SANDBOX_NAME =
  /(^|\/)(\.claude\/[^/]+|\.(bash_profile|bashrc|gitconfig|gitmodules|idea|mcp\.json|profile|ripgreprc|vscode|zprofile|zshrc))$/;
const SANDBOX_LOCKS = [".git/config.lock", ".git/config.worktree.lock"];
const REMOVE_EMPTY_READ_ONLY =
  'for path; do find "./$path" -maxdepth 0 -type f -empty ! -perm /222 -print -delete 2> /dev/null || true; done';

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

export async function removeSandboxLeftovers(directory: string, user: Identity) {
  const repo = { dir: directory, user };
  const status = await rawGit(repo, ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"]);
  const changed = status.split("\0").map((entry) => entry.slice(3));
  const suspects = changed.filter((path) => SANDBOX_NAME.test(path));
  const removed = await shell(repo, REMOVE_EMPTY_READ_ONLY, ...suspects, ...SANDBOX_LOCKS);
  if (removed) console.log(`Removed empty files the sandbox left behind: ${removed.trim().split("\n").join(", ")}`);
}

export async function saveCommits(
  directory: string,
  base: string,
  message: string,
  bundle: string,
  user: Identity,
) {
  await removeSandboxLeftovers(directory, user);
  if (await git(directory, ["status", "--porcelain"], user)) {
    await git(directory, ["add", "--all"], user);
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
