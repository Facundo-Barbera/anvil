import type { ObjectStore } from "./object-store.js";

// Where a conversation can be kept: below this prefix of the store, and in this folder of the disk.
export type ConversationPlace = { objects: ObjectStore; prefix: string; stateDir: string };

export type Slot = "a" | "b";

// How the conversation of an agent is kept with the files of its thread.
export interface Conversation {
  // Which of these messages the saved conversation already has.
  holds(sessionId: string, ids: string[]): Promise<string[]>;
  // Throws when the conversation would be lost.
  check(sessionId: string): Promise<void>;
  // Before the snapshot of the thread names this slot. The other one belongs to the last snapshot.
  save(slot: Slot): Promise<void>;
  // On a new machine, from the slot of its snapshot.
  restore(slot: Slot): Promise<void>;
}
