import { dirname } from "node:path";
import type { RepositoryGrant } from "../contracts/pr11.js";
import { gitToFile } from "../lifecycle/run-as.js";
import { git, type Identity } from "./git.js";

const AUTHOR = ["-c", "user.name=anvil", "-c", "user.email=noreply@anvil.bixku.dev"];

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

export async function saveCommits(
  directory: string,
  base: string,
  message: string,
  bundle: string,
  user: Identity,
) {
  if (await git(directory, ["status", "--porcelain"], user)) {
    await git(directory, ["add", "--all"], user);
    await git(directory, [...AUTHOR, "commit", "--quiet", "--no-verify", "-m", message], user);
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
