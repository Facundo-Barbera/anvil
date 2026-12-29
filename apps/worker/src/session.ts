import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import type { OpenSession } from "../contracts/pr9.js";
import { handOverConfig, S3ObjectStore, ThreadWorkspace } from "../lifecycle/index.js";
import { checkout, saveCommits } from "../repo/workspace.js";
import { saveArtifacts } from "./artifacts.js";
import { deliveryKey } from "@anvil/protocol";

const STATE_DIRECTORY = "/var/lib/anvil";
const BASE_FILE = path.join(STATE_DIRECTORY, "base");

async function readBase() {
  try {
    return await readFile(BASE_FILE, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export const openSession: OpenSession = async ({ threadId, cwd, user, storage, repository: grant }) => {
  await mkdir(STATE_DIRECTORY, { recursive: true });
  const client = new S3Client({ region: storage.region, credentials: storage.credentials });
  const objects = new S3ObjectStore(client, storage.bucket);

  const repository = {
    base: await readBase(),
    async clone(directory: string, base = "") {
      if (!grant) throw new Error("This turn has no access to its repository");
      repository.base = await checkout(grant, directory, user, base);
      await writeFile(BASE_FILE, repository.base, { flush: true, mode: 0o600 });
    },
  };
  const workspace = new ThreadWorkspace({
    threadId,
    cwd,
    stateDir: STATE_DIRECTORY,
    objects,
    user,
    repository,
  });
  const opened = await workspace.open();
  let { sessionId } = opened;

  if (grant && !repository.base && opened.source !== "snapshot") {
    for (const name of await readdir(cwd)) await rm(path.join(cwd, name), { recursive: true, force: true });
    await repository.clone(cwd);
  }

  return {
    get sessionId() {
      return sessionId;
    },
    store: workspace.sessionStore,
    beforeStart: (environment) => handOverConfig(environment, user),
    async observe(message) {
      if ("session_id" in message && message.session_id) sessionId = message.session_id;
      await workspace.observe(message);
    },
    save: (turnId) => workspace.save(turnId),
    saveArtifacts: (paths, record) =>
      saveArtifacts({ paths, record, threadId, objects, repo: { dir: cwd, user }, stateDir: STATE_DIRECTORY }),
    async saveCommits() {
      if (!repository.base) return null;
      const bundle = path.join(STATE_DIRECTORY, "delivery.bundle");
      try {
        const commit = await saveCommits(cwd, repository.base, `anvil thread ${threadId}`, bundle, user);
        if (commit) await objects.putFile(deliveryKey(threadId, commit), bundle);
        return commit;
      } finally {
        await rm(bundle, { force: true });
      }
    },
  };
};
