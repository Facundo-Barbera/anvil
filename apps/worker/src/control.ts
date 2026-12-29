import { EventEmitter, once } from "node:events";

const NOTE =
  "The owner took control of the desktop and has now given it back. Look at the screen and the files before you continue, because they may have changed.";

export function ownerControl() {
  const changes = new EventEmitter();
  let taken = new AbortController();
  let unnoticed = false;

  return {
    change(controlled: boolean) {
      if (controlled === taken.signal.aborted) return;
      if (controlled) {
        unnoticed = true;
        taken.abort();
      } else {
        taken = new AbortController();
        changes.emit("released");
      }
    },
    taken: () => taken.signal,
    async released(signal: AbortSignal) {
      signal.throwIfAborted();
      if (taken.signal.aborted) await once(changes, "released", { signal });
    },
    takeNote() {
      const note = unnoticed ? NOTE : null;
      unnoticed = false;
      return note;
    },
  };
}

export type OwnerControl = ReturnType<typeof ownerControl>;
