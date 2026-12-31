import { execFileSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import {
  chmod,
  chown,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { createCheckpoint, restoreCheckpoint } from "./checkpoint.js";
import type { ObjectStore } from "./object-store.js";
import type { AgentUser } from "./run-as.js";
import { SpooledSessionStore } from "./session-store.js";
import {
  readSnapshot,
  snapshotKey,
  threadPrefix,
  type Snapshot,
} from "./snapshot.js";

type RepositoryWorkspace = {
  base: string;
  clone(directory: string, base: string): Promise<void>;
};

type LocalState = {
  sequence: number;
  sessionId: string | null;
  incomplete: boolean;
};

type SessionMessage = { type: string; subtype?: string; session_id?: string };

export type Opened = {
  source: "fresh" | "disk" | "snapshot";
  sessionId: string | null;
};

export class ThreadWorkspace {
  readonly sessionStore: SpooledSessionStore;
  readonly #threadId: string;
  readonly #cwd: string;
  readonly #stateDir: string;
  readonly #gitDir: string;
  readonly #objects: ObjectStore;
  readonly #user: AgentUser | undefined;
  readonly #repository: RepositoryWorkspace | undefined;
  #state: LocalState = { sequence: 0, sessionId: null, incomplete: false };

  constructor(input: {
    threadId: string;
    cwd: string;
    stateDir: string;
    objects: ObjectStore;
    user?: AgentUser;
    repository?: RepositoryWorkspace;
  }) {
    this.#threadId = input.threadId;
    this.#cwd = input.cwd;
    this.#stateDir = input.stateDir;
    this.#gitDir = join(input.stateDir, "git");
    this.#objects = input.objects;
    this.#user = input.user;
    this.#repository = input.repository;
    this.sessionStore = new SpooledSessionStore(
      input.objects,
      `${threadPrefix(input.threadId)}transcripts/`,
      join(input.stateDir, "spool"),
    );
  }

  async open(): Promise<Opened> {
    await mkdir(this.#stateDir, { recursive: true });
    await chmod(this.#stateDir, 0o711);
    await this.#agentDirectory(this.#gitDir);
    await this.#agentDirectory(this.#cwd);

    const local = await this.#readState();
    const snapshot = await readSnapshot(this.#objects, this.#threadId);
    if (local) {
      if (snapshot && snapshot.sequence > local.sequence) {
        throw new Error("this disk is older than the saved snapshot");
      }
      this.#state = local;
      return { source: "disk", sessionId: local.sessionId };
    }
    if (snapshot) {
      await this.#restore(snapshot);
      return { source: "snapshot", sessionId: snapshot.sessionId };
    }
    await this.#writeState({});
    return { source: "fresh", sessionId: null };
  }

  async observe(message: SessionMessage) {
    if (message.type === "system" && message.subtype === "mirror_error") {
      await this.#writeState({ incomplete: true });
    }
    if (message.session_id && message.session_id !== this.#state.sessionId) {
      await this.#writeState({ sessionId: message.session_id });
    }
  }

  // A turn is saved once, unless it went on after that.
  async save(turnId: string, again = false): Promise<Snapshot> {
    if (this.#state.incomplete) {
      throw new Error("the session mirror lost entries; keep this disk");
    }
    const { sessionId } = this.#state;
    if (sessionId && !(await this.sessionStore.has(sessionId))) {
      throw new Error("the session was never mirrored; set CLAUDE_CONFIG_DIR for the agent");
    }
    const saved = await readSnapshot(this.#objects, this.#threadId);
    if (saved?.turnId === turnId && !again) return saved;

    const slot = saved?.slot === "a" ? "b" : "a";
    const bundles = join(this.#stateDir, "bundles");
    await rm(bundles, { recursive: true, force: true });
    await mkdir(bundles, { mode: 0o700 });
    try {
      const checkpoints = await createCheckpoint(
        this.#place,
        this.#repository?.base ?? null,
        (index) => join(bundles, String(index)),
      );
      const uploaded: Snapshot["checkpoints"] = [];
      for (const [index, { bundle, ...checkpoint }] of checkpoints.entries()) {
        const key = `${threadPrefix(this.#threadId)}checkpoints/${slot}/${index}.bundle`;
        await this.#objects.putFile(key, bundle);
        uploaded.push({ ...checkpoint, key });
      }
      await this.sessionStore.flush();

      const sequence = Math.max(this.#state.sequence, saved?.sequence ?? 0) + 1;
      await this.#writeState({ sequence });
      const snapshot: Snapshot = {
        format: 1,
        threadId: this.#threadId,
        turnId,
        sequence,
        sessionId,
        cwd: this.#cwd,
        savedAt: new Date().toISOString(),
        slot,
        checkpoints: uploaded,
      };
      await this.#objects.put(
        snapshotKey(this.#threadId),
        JSON.stringify(snapshot),
      );
      return snapshot;
    } finally {
      await rm(bundles, { recursive: true, force: true });
    }
  }

  get #place() {
    return { cwd: this.#cwd, gitDir: this.#gitDir, user: this.#user };
  }

  async #agentDirectory(path: string) {
    await mkdir(path, { recursive: true });
    if (this.#user) await chown(path, this.#user.uid, this.#user.gid);
  }

  async #restore(snapshot: Snapshot) {
    if (snapshot.cwd !== this.#cwd) {
      throw new Error("a session resumes only from its original folder");
    }
    const marker = join(this.#stateDir, "restoring");
    if (existsSync(marker)) {
      await empty(this.#cwd);
      await empty(this.#gitDir);
    } else if ((await readdir(this.#cwd)).length) {
      throw new Error("refusing to restore over a folder with files in it");
    }
    await writeFile(marker, "");

    const root = snapshot.checkpoints[0];
    if (root?.base) {
      if (!this.#repository) {
        throw new Error("this snapshot needs its repository to be cloned");
      }
      await this.#repository.clone(this.#cwd, root.base);
    }
    const bundle = join(this.#stateDir, "restore.bundle");
    for (const checkpoint of snapshot.checkpoints) {
      await this.#objects.getFile(checkpoint.key, bundle);
      await chmod(bundle, 0o644);
      await restoreCheckpoint(this.#place, checkpoint, bundle);
      await rm(bundle);
    }
    await this.#writeState({
      sequence: snapshot.sequence,
      sessionId: snapshot.sessionId,
    });
    await rm(marker);
  }

  async #readState() {
    try {
      const body = await readFile(join(this.#stateDir, "state.json"), "utf8");
      return JSON.parse(body) as LocalState;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async #writeState(change: Partial<LocalState>) {
    this.#state = { ...this.#state, ...change };
    const path = join(this.#stateDir, "state.json");
    await writeFile(`${path}.partial`, JSON.stringify(this.#state), {
      flush: true,
      mode: 0o600,
    });
    await rename(`${path}.partial`, path);
  }
}

export function handOverConfig(
  env: Record<string, string | undefined>,
  user: AgentUser,
) {
  const config = env.CLAUDE_CONFIG_DIR;
  if (!config) return;
  const owner = lstatSync(config, { throwIfNoEntry: false })?.uid;
  if (owner === undefined || owner === user.uid) return;

  const inTemp = relative(tmpdir(), config);
  if (inTemp.startsWith("..")) {
    throw new Error("the agent cannot read its configuration folder");
  }
  const top = join(tmpdir(), inTemp.split(sep)[0]!);
  execFileSync("chown", ["-hR", `${user.uid}:${user.gid}`, "--", top]);
}

async function empty(directory: string) {
  for (const name of await readdir(directory)) {
    await rm(join(directory, name), { recursive: true, force: true });
  }
}
