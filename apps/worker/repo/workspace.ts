import { lstat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { COMMITTER } from "@anvil/git";
import { git as gitIn, gitLine, gitToFile, shell, tryGit, type Repo } from "../lifecycle/run-as.js";
import { git, gitHubAddress, relayAddress, type Identity } from "./git.js";

const DELIVERY_SUBJECT = "anvil thread ";
const SANDBOX_NAME =
  /(^|\/)(\.claude\/[^/]+|\.(bash_profile|bashrc|gitconfig|gitmodules|idea|mcp\.json|profile|ripgreprc|vscode|zprofile|zshrc))$/;
const SANDBOX_LOCKS = [".git/config.lock", ".git/config.worktree.lock"];
const LIST_EMPTY =
  'for path; do find "./$path" -maxdepth 0 -type f -empty -printf "%m %p\\0" 2> /dev/null || true; done';

export async function checkout(repository: string, directory: string, user: Identity, base?: string) {
  await git(dirname(directory), ["clone", "--quiet", "--", `${relayAddress(repository)}.git`, directory], user);
  await git(directory, ["remote", "set-url", "origin", `${gitHubAddress(repository)}.git`], user);
  await git(directory, ["remote", "set-url", "--push", "origin", "anvil-delivers-the-commits"], user);
  if (!base) return git(directory, ["rev-parse", "HEAD"], user);

  const present = await git(directory, ["cat-file", "-e", `${base}^{commit}`], user).then(
    () => true,
    () => false,
  );
  if (!present) await git(directory, ["fetch", "--quiet", `${relayAddress(repository)}.git`, base], user);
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

const NOTHING = /^0+$/;

// What git log and git diff-index say with --raw -z: what each path was before it changed.
function addVersions(raw: string, versions: Map<string, Set<string>>) {
  for (const [, before, path] of raw.matchAll(/:\d+ \d+ ([0-9a-f]+) [0-9a-f]+ [A-Z]\d*\0([^\0]+)\0/g)) {
    versions.set(path!, (versions.get(path!) ?? new Set()).add(before!));
  }
}

async function isOlder(repo: Repo, path: string, versions: Set<string>) {
  const file = await lstat(join(repo.dir, path)).catch(() => null);
  const wasMissing = [...versions].some((version) => NOTHING.test(version));
  // The sandbox holds the place of some missing files with an empty one.
  if (!file || (file.isFile() && !file.size && wasMissing)) return wasMissing;
  return file.isFile() && versions.has(await gitLine(repo, ["hash-object", "--", path]));
}

// Git keeps no time for what it never read from the disk, such as a patch from git apply --cached.
const cameFromDisk = async (repo: Repo, path: string) => !/^ *mtime: 0:0$/m.test(await gitIn(repo, ["ls-files", "--debug", "--", `:(literal)${path}`]));

// Some files are read-only for the commands of the agent, so it changes them in the index and their files stay as they
// were. The files follow the index here, or adding them would take the change back. A file with anything else in it than
// an older version is work of the agent, and it wins as always.
async function writeIndexedChanges(repo: Repo, base: string) {
  const versions = new Map<string, Set<string>>();
  addVersions(await gitIn(repo, ["log", "-m", "--format=", "--raw", "-z", "--no-abbrev", "--no-renames", `${base}..HEAD`]), versions);
  addVersions(await gitIn(repo, ["diff-index", "--cached", "--raw", "-z", "--no-abbrev", "--no-renames", "HEAD"]), versions);
  const olderOf = async (listed: string) => {
    const older: string[] = [];
    for (const path of listed.split("\0")) {
      const before = versions.get(path);
      if (before && (await isOlder(repo, path, before))) older.push(path);
    }
    return older;
  };

  const written: string[] = [];
  for (const path of await olderOf(await gitIn(repo, ["diff-files", "--name-only", "-z"]))) {
    if (!(await cameFromDisk(repo, path))) written.push(path);
  }
  const removed = await olderOf(await gitIn(repo, ["ls-files", "-z", "--others", "--exclude-standard"]));
  if (written.length) await gitIn(repo, ["checkout-index", "--force", "--index", "--", ...written]);
  if (removed.length) await shell(repo, 'rm -f -- "$@"', ...removed);
  if (written.length || removed.length) console.log(`Changed only in the index, so written to the disk: ${[...written, ...removed].join(", ")}`);
}

// Where the new commits have what `finds` looks for: files by name, and messages by commit. What the clone brought and
// `known`, which came from the branch they go to later, is not new.
export async function findInCommits(directory: string, known: string[], user: Identity, finds: (text: string) => boolean) {
  const repo = { dir: directory, user };
  const commits = await gitLine(repo, ["rev-list", "HEAD", "--not", ...known, "--remotes=origin"]);
  const places = new Set<string>();
  for (const commit of commits.split("\n").filter(Boolean)) {
    if (finds(await gitIn(repo, ["log", "-1", "--format=%B", commit]))) places.add(`the message of commit ${commit.slice(0, 12)}`);
    // Of a merge, only what neither side had.
    const patch = await gitIn(repo, [
      "-c", "core.quotePath=false", "log", "-1", "--format=", "--patch", "--remerge-diff", "--text", "--unified=0", "--no-renames",
      "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", commit,
    ]);
    for (const file of patch.split(/^diff --git /m).slice(1)) {
      const path = /^\+\+\+ "?b\/(.*?)"?\t?$/m.exec(file)?.[1];
      if (!path) continue;
      const added = file.slice(file.search(/^@@/m)).split("\n").filter((line) => line.startsWith("+")).map((line) => line.slice(1));
      if (finds(path) || finds(added.join("\n"))) places.add(path);
    }
  }
  return [...places];
}

export async function saveCommits(
  directory: string,
  base: string,
  threadId: string,
  user: Identity,
) {
  await removeSandboxLeftovers(directory, user);
  await writeIndexedChanges({ dir: directory, user }, base);
  await git(directory, ["add", "--all"], user);
  if (await git(directory, ["diff", "--cached", "--name-only"], user)) {
    await git(directory, [...COMMITTER, "commit", "--quiet", "--no-verify", "-m", `${DELIVERY_SUBJECT}${threadId}`], user);
  }
  const commit = await git(directory, ["rev-parse", "HEAD"], user);
  return commit === base ? null : commit;
}

export async function bundleCommits(directory: string, base: string, bundle: string, user: Identity) {
  await gitToFile(
    { dir: directory, user },
    ["bundle", "create", "--quiet", "--version=2", "-", "HEAD", `^${base}`],
    bundle,
  );
}
