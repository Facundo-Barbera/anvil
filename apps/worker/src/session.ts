import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { handOverConfig, S3ObjectStore, ThreadWorkspace } from "../lifecycle/index.js";
import { checkout, removeSandboxLeftovers, repairGit, bundleCommits, findInCommits, saveCommits } from "../repo/workspace.js";
import { abandon, catchUp, fetchLatest, latestOf, restore } from "../repo/catch-up.js";
import { saveArtifacts } from "./artifacts.js";
import { repositoryOf } from "./github.js";
import type { AgentUser } from "./environment.js";
import { conversationsOf } from "./opencode-home.js";
import { deliveryKey, type DeliveryConflict, type NewArtifact } from "@anvil/protocol";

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

type SessionInput = {
  threadId: string;
  cwd: string;
  user: AgentUser;
  storage: {
    bucket: string;
    region: string;
    credentials(): Promise<{
      accessKeyId: string;
      secretAccessKey: string;
      sessionToken: string;
      expiration: Date;
    }>;
  };
  // As in owner/name.
  repository: string | null;
};

export async function openSession({ threadId, cwd, user, storage, repository: name }: SessionInput) {
  await mkdir(STATE_DIRECTORY, { recursive: true });
  const client = new S3Client({ region: storage.region, credentials: storage.credentials });
  const objects = new S3ObjectStore(client, storage.bucket);

  let cloned = false;
  const repository = {
    base: await readBase(),
    async clone(directory: string, base = "") {
      if (!name) throw new Error("This turn has no access to its repository");
      repository.base = await checkout(name, directory, user, base);
      await writeFile(BASE_FILE, repository.base, { flush: true, mode: 0o600 });
      cloned = true;
    },
  };
  const workspace = new ThreadWorkspace({
    threadId,
    cwd,
    stateDir: STATE_DIRECTORY,
    objects,
    user,
    repository,
    conversations: conversationsOf(user),
  });
  const opened = await workspace.open();

  if (name && !repository.base && opened.source !== "snapshot") {
    for (const name of await readdir(cwd)) await rm(path.join(cwd, name), { recursive: true, force: true });
    await repository.clone(cwd);
  }
  // A machine that was lost can have left the workspace between two commits.
  if (repository.base) await abandon(cwd, user);
  // The default branch as the commits were last put on top of it.
  let upstream: string[] = [];
  const removeLeftovers = () => (repository.base ? removeSandboxLeftovers(cwd, user) : repairGit(cwd, user));
  await removeLeftovers();

  return {
    source: opened.source,
    cloned,
    get state() {
      return workspace.state;
    },
    remember: (change: Parameters<typeof workspace.remember>[0]) => workspace.remember(change),
    store: workspace.sessionStore,
    async conversation() {
      const { sessionId } = workspace.state;
      return (sessionId && (await workspace.sessionStore.conversation(sessionId))) || [];
    },
    beforeStart: (environment: Record<string, string | undefined>) => handOverConfig(environment, user),
    async save(turnId: string, again = false) {
      await removeLeftovers();
      return workspace.save(turnId, again);
    },
    // Puts the commits on top of the latest default branch. Each call goes on until the next conflict, and returns null
    // once there is none left.
    async startCatchUp({ branch, repository: from }: DeliveryConflict) {
      const commit = await fetchLatest(cwd, branch, repositoryOf(from), user, STATE_DIRECTORY);
      const latest = await latestOf(cwd, user);
      let files: string[] = [];
      return {
        async next() {
          const stop = await catchUp(cwd, user, files);
          files = stop?.files ?? [];
          return stop;
        },
        async end() {
          await abandon(cwd, user);
          upstream = [latest];
        },
        restore: () => restore(cwd, commit, user),
      };
    },
    saveArtifacts: (paths: string[], record: (artifact: NewArtifact) => Promise<void>, clean: (text: string) => string) =>
      saveArtifacts({ paths, record, clean, threadId, objects, repo: { dir: cwd, user }, stateDir: STATE_DIRECTORY }),
    // Null without new commits. When some have what `finds` looks for, it only says where.
    async saveCommits(finds: ((text: string) => boolean) | null): Promise<{ commit: string; secretsIn: string[] } | null> {
      if (!repository.base) return null;
      const commit = await saveCommits(cwd, repository.base, threadId, user);
      if (!commit) return null;
      const secretsIn = finds ? await findInCommits(cwd, [repository.base, ...upstream], user, finds) : [];
      if (secretsIn.length) return { commit, secretsIn };
      const bundle = path.join(STATE_DIRECTORY, "delivery.bundle");
      try {
        await bundleCommits(cwd, repository.base, bundle, user);
        await objects.putFile(deliveryKey(threadId, commit), bundle);
        return { commit, secretsIn };
      } finally {
        await rm(bundle, { force: true });
      }
    },
  };
}

export type ThreadSession = Awaited<ReturnType<typeof openSession>>;
