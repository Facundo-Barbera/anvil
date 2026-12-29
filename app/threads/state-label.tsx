import type { ThreadSummary } from "@/lib/contracts/pr7";
import styles from "./review.module.css";

const words = {
  queued: "Queued",
  running: "Running",
  waiting: "Waiting",
  done: "Done",
  failed: "Failed",
  canceled: "Canceled",
};

export function StateLabel({ thread }: { thread: ThreadSummary }) {
  const waiting = thread.state === "waiting" && thread.waitingFor;
  return (
    <span className={styles.state} data-attention={Boolean(waiting)}>
      {waiting ? `Waiting for ${thread.waitingFor}` : words[thread.state]}
    </span>
  );
}
