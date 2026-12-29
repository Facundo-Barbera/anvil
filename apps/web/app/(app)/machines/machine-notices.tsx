import { Button } from "@anvil/ui/button";
import { Notice } from "@anvil/ui/notice";
import { X } from "lucide-react";
import Link from "next/link";
import { When } from "../threads/when";
import type { MachineAction, Snapshot } from "./types";

const titles: Record<Snapshot["notices"][number]["kind"], string> = {
  long_task: "This task has been running for 4 hours",
  start_failed: "The machine did not start after 3 tries",
  save_failed: "The work on this machine could not be saved, so the machine is kept",
};

type Props = { notices: Snapshot["notices"]; onRun: (action: MachineAction) => void };

export function MachineNotices({ notices, onRun }: Props) {
  return notices.map(({ id, kind, thread_id, thread, created_at }) => (
    <Notice key={id} kind="warning" title={titles[kind]}>
      <p>
        <Link href={`/threads/${encodeURIComponent(thread_id)}`}>{thread.title}</Link>,{" "}
        <When at={created_at} />
      </p>
      <Button onClick={() => onRun({ action: "dismiss", notice_id: id })}>
        <X aria-hidden />
        Dismiss
      </Button>
    </Notice>
  ));
}
