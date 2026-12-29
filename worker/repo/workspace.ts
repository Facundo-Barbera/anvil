import { dirname } from "node:path";
import type { RepositoryGrant } from "../contracts/pr11.js";
import { git } from "./git.js";

const AUTHOR = ["-c", "user.name=anvil", "-c", "user.email=noreply@anvil.bixku.dev"];

export async function checkout(grant: RepositoryGrant, directory: string, ref?: string) {
  await git(
    dirname(directory),
    ["clone", "--quiet", ...(ref ? ["--branch", ref] : []), "--", grant.cloneUrl, directory],
    grant.token,
  );
  await git(directory, ["remote", "set-url", "--push", "origin", "anvil-delivers-the-commits"]);
  return { base: await git(directory, ["rev-parse", "HEAD"]) };
}

export async function saveCommits(directory: string, base: string, message: string, bundle: string) {
  if (await git(directory, ["status", "--porcelain"])) {
    await git(directory, ["add", "--all"]);
    await git(directory, [...AUTHOR, "commit", "--quiet", "--no-verify", "-m", message]);
  }
  const commit = await git(directory, ["rev-parse", "HEAD"]);
  if (commit === base) return null;

  await git(directory, ["bundle", "create", "--quiet", "--version=2", bundle, "HEAD", `^${base}`]);
  return { commit, bundle };
}
