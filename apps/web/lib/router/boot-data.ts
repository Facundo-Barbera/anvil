import type { BootData, ThreadQueue, WorkerRelease } from "@/lib/contracts/pr9";
import { BOOT_WINDOW } from "./limits";
import { ticketOffice } from "./tickets";
import { userData } from "./user-data";

type BootDataOptions = {
  url: string;
  ticketKey: string;
  queue: Pick<ThreadQueue, "current">;
  release: WorkerRelease;
  everyBoot: (script: string) => string;
};

export function createBootData({ url, ticketKey, queue, release, everyBoot }: BootDataOptions): BootData {
  const tickets = ticketOffice(ticketKey);

  return {
    async issue(threadId, purpose) {
      const [thread, worker] = await Promise.all([queue.current(threadId), release.current()]);
      if (!thread) throw new Error("There is no thread to start a machine for");
      const code = tickets.issue(
        purpose === "save" ? "save" : "boot",
        { threadId, stateVersion: thread.stateVersion },
        new Date(Date.now() + BOOT_WINDOW),
      );
      return everyBoot(userData({ url, code, release: worker, profile: thread.profile }));
    },
  };
}
