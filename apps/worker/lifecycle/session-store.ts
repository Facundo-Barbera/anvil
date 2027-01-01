import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  SessionKey,
  SessionStore,
  SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk";
import type { Conversation, ConversationPlace } from "./conversation.js";
import type { ObjectStore } from "./object-store.js";

type Batch = { key: string; body: string };

const PARALLEL_READS = 48;

export class SpooledSessionStore implements SessionStore {
  readonly #objects: ObjectStore;
  readonly #prefix: string;
  readonly #spool: string;
  #sequence = 0;
  onStored?: (entries: SessionStoreEntry[]) => void;
  #draining: Promise<void> | null = null;

  constructor(objects: ObjectStore, prefix: string, spool: string) {
    this.#objects = objects;
    this.#prefix = prefix;
    this.#spool = spool;
  }

  async append(key: SessionKey, entries: SessionStoreEntry[]) {
    if (!entries.length) return;
    this.#sequence = Math.max(this.#sequence + 1, Date.now());
    const name = `${String(this.#sequence).padStart(15, "0")}.jsonl`;
    const batch: Batch = {
      key: `${this.#transcript(key)}${name}`,
      body: entries.map((entry) => JSON.stringify(entry)).join("\n"),
    };
    await mkdir(this.#spool, { recursive: true, mode: 0o700 });
    const path = join(this.#spool, name);
    await writeFile(`${path}.partial`, JSON.stringify(batch), { flush: true });
    await rename(`${path}.partial`, path);
    if (!key.subpath) this.onStored?.(entries);
    this.flush().catch(() => {});
  }

  async load(key: SessionKey) {
    const prefix = this.#transcript(key);
    const parts = new Map<string, string>();
    for (const batch of await this.#pending()) {
      if (batch.key.startsWith(prefix)) parts.set(batch.key, batch.body);
    }
    const stored = (await this.#objects.list(prefix)).filter(
      (part) => !parts.has(part),
    );
    for (let i = 0; i < stored.length; i += PARALLEL_READS) {
      await Promise.all(
        stored.slice(i, i + PARALLEL_READS).map(async (part) => {
          parts.set(part, await this.#objects.read(part));
        }),
      );
    }
    if (!parts.size) return null;

    const names = [...parts.keys()].sort();
    const last = Number(names.at(-1)!.slice(prefix.length, -".jsonl".length));
    this.#sequence = Math.max(this.#sequence, last);

    const seen = new Set<string>();
    const entries: SessionStoreEntry[] = [];
    for (const name of names) {
      for (const line of parts.get(name)!.split("\n")) {
        const entry = JSON.parse(line) as SessionStoreEntry;
        if (entry.uuid) {
          if (seen.has(entry.uuid)) continue;
          seen.add(entry.uuid);
        }
        entries.push(entry);
      }
    }
    return entries;
  }

  async listSubkeys(key: { projectKey: string; sessionId: string }) {
    const prefix = `${this.#session(key)}sub/`;
    const keys = [
      ...(await this.#pending()).map((batch) => batch.key),
      ...(await this.#objects.list(prefix)),
    ];
    const subkeys = keys
      .filter((name) => name.startsWith(prefix))
      .map((name) => decodeURIComponent(name.slice(prefix.length).split("/")[0]!));
    return [...new Set(subkeys)];
  }

  async has(sessionId: string) {
    return (await this.#projectOf(sessionId)) !== null;
  }

  async conversation(sessionId: string) {
    const projectKey = await this.#projectOf(sessionId);
    return projectKey === null ? null : this.load({ projectKey, sessionId });
  }

  async #projectOf(sessionId: string) {
    const segment = `/${encodeURIComponent(sessionId)}/main/`;
    const keys = [
      ...(await this.#pending()).map((batch) => batch.key),
      ...(await this.#objects.list(this.#prefix)),
    ];
    const found = keys.find((key) => key.includes(segment));
    return found ? decodeURIComponent(found.slice(this.#prefix.length).split("/")[0]!) : null;
  }

  async flush() {
    while (this.#draining) await this.#draining.catch(() => {});
    this.#draining = this.#drain().finally(() => {
      this.#draining = null;
    });
    return this.#draining;
  }

  async #drain() {
    for (const name of await this.#names()) {
      const path = join(this.#spool, name);
      const batch = JSON.parse(await readFile(path, "utf8")) as Batch;
      await this.#objects.put(batch.key, batch.body);
      await rm(path);
    }
  }

  async #names() {
    await mkdir(this.#spool, { recursive: true, mode: 0o700 });
    return (await readdir(this.#spool))
      .filter((name) => name.endsWith(".jsonl"))
      .sort();
  }

  async #pending() {
    const batches: Batch[] = [];
    for (const name of await this.#names()) {
      const body = await readFile(join(this.#spool, name), "utf8").catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return null;
          throw error;
        },
      );
      if (body) batches.push(JSON.parse(body) as Batch);
    }
    return batches;
  }

  #session(key: { projectKey: string; sessionId: string }) {
    return `${this.#prefix}${encodeURIComponent(key.projectKey)}/${encodeURIComponent(key.sessionId)}/`;
  }

  #transcript(key: SessionKey) {
    const session = this.#session(key);
    return key.subpath
      ? `${session}sub/${encodeURIComponent(key.subpath)}/`
      : `${session}main/`;
  }
}

// Claude Code writes to its queue when it takes a message, which is before the agent reads it.
function idsIn(entries: SessionStoreEntry[], ids: string[]) {
  const text = JSON.stringify(entries.filter(({ type }) => type !== "queue-operation"));
  return ids.filter((id) => text.includes(id));
}

// The conversation of Claude Code. The Agent SDK writes it to the store as it grows, and reads it from there.
export class ClaudeConversation implements Conversation {
  readonly store: SpooledSessionStore;
  // Hears of every new piece of the conversation, and can ask which messages are in it.
  onRead?: (holds: (ids: string[]) => string[]) => void;

  constructor({ objects, prefix, stateDir }: ConversationPlace) {
    this.store = new SpooledSessionStore(objects, `${prefix}transcripts/`, join(stateDir, "spool"));
    this.store.onStored = (entries) => this.onRead?.((ids) => idsIn(entries, ids));
  }

  async holds(sessionId: string, ids: string[]) {
    return idsIn((await this.store.conversation(sessionId)) ?? [], ids);
  }

  async check(sessionId: string) {
    if (!(await this.store.has(sessionId))) {
      throw new Error("the session was never mirrored; set CLAUDE_CONFIG_DIR for the agent");
    }
  }

  save() {
    return this.store.flush();
  }

  // Claude Code gets it from the store when it starts.
  async restore() {}
}
