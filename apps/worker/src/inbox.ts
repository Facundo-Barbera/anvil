import { EventEmitter, once } from "node:events";
import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import type { TurnMessage } from "@anvil/protocol";

type InboxInput = {
  // Gets the files of a message onto the disk, before the agent reads about them.
  fetchFiles(message: TurnMessage): Promise<void>;
  onRead(id: string): void;
};

// Claude Code writes to its queue when it takes a message, which is before the agent reads it.
function idsIn(entries: SessionStoreEntry[], ids: string[]) {
  const text = JSON.stringify(entries.filter(({ type }) => type !== "queue-operation"));
  return ids.filter((id) => text.includes(id));
}

// The messages sent to the thread. One is read when its id is in the stored conversation: that is what a later turn
// starts from, so the agent gets every message once, even if the worker ends between two of these steps.
export function inbox({ fetchFiles, onRead }: InboxInput) {
  const known = new Set<string>();
  const unread = new Map<string, TurnMessage>();
  const unreported = new Set<string>();
  // Taken back before the agent read them.
  const withdrawn = new Set<string>();
  const unreportedWithdrawn = new Set<string>();
  let takeFromAgent: ((id: string) => Promise<boolean>) | null = null;
  const changes = new EventEmitter();
  let arriving = Promise.resolve();

  async function receive(message: TurnMessage) {
    try {
      await fetchFiles(message);
      unread.set(message.id, message);
      changes.emit("arrived");
    } catch (error) {
      known.delete(message.id);
      console.error(`A message waits for its files: ${error instanceof Error ? error.message : "unknown"}`);
    }
  }

  function read(ids: string[]) {
    for (const id of ids) {
      if (!unread.delete(id)) continue;
      unreported.add(id);
      onRead(id);
    }
  }

  function gone(id: string) {
    known.add(id);
    unread.delete(id);
    withdrawn.add(id);
    unreportedWithdrawn.add(id);
  }

  return {
    // While an agent runs it may hold messages that it did not read. This takes one of them back, or says that it cannot.
    heldBy(take: typeof takeFromAgent) {
      takeFromAgent = take;
    },

    // One that the agent is reading stays, and is asked for again with the next heartbeat until it is read.
    async withdraw(ids: string[]) {
      for (const id of ids) {
        if (withdrawn.has(id)) unreportedWithdrawn.add(id);
        else if (!known.has(id)) gone(id);
        else if (unread.has(id) && (!takeFromAgent || (await takeFromAgent(id))) && unread.has(id)) gone(id);
      }
    },
    withdrew: () => withdrawn.size > 0,
    wasRead: (id: string) => known.has(id) && !unread.has(id) && !withdrawn.has(id),

    offer(messages: TurnMessage[]) {
      const fresh = messages.filter(({ id }) => !known.has(id));
      for (const { id } of fresh) known.add(id);
      for (const message of fresh) arriving = arriving.then(() => receive(message));
      return arriving;
    },

    knows: (ids: string[]) => ids.every((id) => known.has(id)),

    // Leaves out the messages that an earlier turn already read.
    recall(entries: SessionStoreEntry[], messages: TurnMessage[]) {
      for (const id of idsIn(entries, messages.map((message) => message.id))) {
        known.add(id);
        unreported.add(id);
      }
    },

    read,

    stored(entries: SessionStoreEntry[]) {
      if (unread.size) read(idsIn(entries, [...unread.keys()]));
    },

    unread: () => [...unread.values()],
    unreported: () => ({ read: [...unreported], removed: [...unreportedWithdrawn] }),
    reported({ read: told, removed }: { read: string[]; removed: string[] }) {
      for (const id of told) unreported.delete(id);
      for (const id of removed) unreportedWithdrawn.delete(id);
    },

    async arrival(signal: AbortSignal) {
      await once(changes, "arrived", { signal }).catch(() => {});
    },
  };
}

export type Inbox = ReturnType<typeof inbox>;
