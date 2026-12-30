import { dirname, join } from "node:path";
import { COMMITTER } from "@anvil/git";
import type { RepositoryGrant } from "@anvil/protocol";
import { gitLine, gitToFile, shell, tryGit, type Repo } from "../lifecycle/run-as.js";
import { git, type Identity } from "./git.js";

const DELIVERY_SUBJECT = "anvil thread ";
const SANDBOX_NAME =
  /(^|\/)(\.claude\/[^/]+|\.(bash_profile|bashrc|gitconfig|gitmodules|idea|mcp\.json|profile|ripgreprc|vscode|zprofile|zshrc))$/;
const SANDBOX_LOCKS = [".git/config.lock", ".git/config.worktree.lock"];
const LIST_EMPTY =
  'for path; do find "./$path" -maxdepth 0 -type f -empty -printf "%m %p\\0" 2> /dev/null || true; done';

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

async function isLeftover(repo: Repo, path: string, readOnly: boolean) {
  if (SANDBOX_LOCKS.includes(path)) return readOnly;
  const committed = await tryGit(repo, ["cat-file", "-s", `HEAD:${path}`]);
  if (committed === null) return readOnly || !path.includes("/");
  if (committed !== "0") return readOnly;
  const added = await gitLine(repo, ["log", "-1", "--diff-filter=A", "--format=%s", "--", `:(literal)${path}`]);
  return added.startsWith(DELIVERY_SUBJECT);
}

export async function removeSandboxLeftovers(directory: string, user: Identity) {
  const repo = { dir: directory, user };
  const files = await git(directory, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], user);
  const named = new Set(files.split("\0").filter((path) => SANDBOX_NAME.test(path)));
  const empty = (await shell(repo, LIST_EMPTY, ...named, ...SANDBOX_LOCKS)).split("\0").filter(Boolean);
  const leftovers: string[] = [];
  for (const entry of empty) {
    const split = entry.indexOf(" ./");
    const path = entry.slice(split + 3);
    const readOnly = (parseInt(entry.slice(0, split), 8) & 0o222) === 0;
    if (await isLeftover(repo, path, readOnly)) leftovers.push(path);
  }
  if (!leftovers.length) return;
  await shell(repo, 'rm -f -- "$@"', ...leftovers);
  console.log(`Removed empty files the sandbox left behind: ${leftovers.join(", ")}`);
}

// The sandbox holds the place of a missing .git with an empty folder, and fills one that exists with files of its own.
// After a power cut both stay, and Git then refuses the workspace as a broken repository, so no save would ever work.
const REPAIR_GIT = `[ -L .git ] || chmod -R u+rwX .git
if [ -n "$(find .git \\( -type l -o -type f -size +0 ! -path .git/commondir ! -path .git/info/exclude \\) -print -quit)" ]; then
  kept="broken-git-$(date +%s)"
  mv .git "$kept"
  echo "Git could not read .git, so it is now $kept"
else
  rm -rf .git
  echo "Removed the .git the sandbox left behind"
fi`;

// What only the sandbox wrote is removed. Anything else is moved, so that it is saved like any other file.
export async function repairGit(directory: string, user: Identity) {
  const repo = { dir: directory, user };
  if (!(await shell(repo, "find . -mindepth 1 -maxdepth 1 -name .git"))) return;
  try {
    await gitLine({ ...repo, gitDir: join(directory, ".git") }, ["rev-parse", "--git-dir"]);
  } catch (error) {
    if (!/not a git repository|invalid gitfile/.test(String((error as { stderr?: unknown }).stderr))) throw error;
    console.log((await shell(repo, REPAIR_GIT)).trim());
  }
}

export async function saveCommits(
  directory: string,
  base: string,
  threadId: string,
  bundle: string,
  user: Identity,
) {
  await removeSandboxLeftovers(directory, user);
  await git(directory, ["add", "--all"], user);
  if (await git(directory, ["diff", "--cached", "--name-only"], user)) {
    await git(directory, [...COMMITTER, "commit", "--quiet", "--no-verify", "-m", `${DELIVERY_SUBJECT}${threadId}`], user);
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
