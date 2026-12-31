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

  return {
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
    unreported: () => [...unreported],
    reported(ids: string[]) {
      for (const id of ids) unreported.delete(id);
    },

    async arrival(signal: AbortSignal) {
      await once(changes, "arrived", { signal }).catch(() => {});
    },
  };
}

export type Inbox = ReturnType<typeof inbox>;
