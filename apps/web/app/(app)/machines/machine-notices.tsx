import { Notice } from "@anvil/ui/notice";
import Link from "next/link";
import { shortTitle } from "@anvil/server/threads/title";
import { When } from "../threads/when";
import type { Snapshot } from "./types";

type Item = Snapshot["notices"][number];

const words: Record<Item["kind"], { title: string; more: string }> = {
  long_task: { title: "This task has been running for 4 hours", more: "It keeps going by itself." },
  start_failed: { title: "The machine did not start after 3 tries", more: "Its thread can be continued." },
  save_failed: {
    title: "The work on this machine could not be saved, so the machine is kept",
    more: "Nothing is lost. Continuing the thread picks the work up again.",
  },
};

export function MachineNotices({ notices }: Pick<Snapshot, "notices">) {
  return notices.map(({ id, kind, thread_id, title, created_at }) => (
    <Notice key={id} kind="info" title={words[kind].title}>
      <p>
        <Link href={`/threads/${encodeURIComponent(thread_id)}`}>{shortTitle(title)}</Link>, <When at={created_at} />.{" "}
        {words[kind].more}
      </p>
    </Notice>
  ));
}
