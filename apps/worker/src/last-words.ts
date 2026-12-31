import { readFile } from "node:fs/promises";
import type { WorkerEnd } from "@anvil/protocol";
import { anvilClient, TOKEN_FILE } from "./anvil.js";
import { journal } from "./journal.js";
import { openTurn } from "./last-turn.js";
import { redactor } from "./redact.js";

const OOM = "Out of memory|oom-kill";
const FAULTS = ["ABRT", "BUS", "FPE", "ILL", "SEGV", "SYS", "TRAP"];

// systemd runs this whenever the worker ends. The file is still there only if the worker could not leave by itself.
const saved = await readFile(TOKEN_FILE, "utf8").catch(() => null);
if (saved) {
  const { address, token } = JSON.parse(saved) as { address: string; token: string };
  const { SERVICE_RESULT, EXIT_CODE, EXIT_STATUS = "" } = process.env;
  const log = (...args: string[]) => journal("-b", "-o", "short-iso", ...args);

  // The kernel may have killed something else before, so only a kill of this process explains its end.
  const pid = (await openTurn())?.pid;
  const outOfMemory = pid !== undefined && log("-k", "-n", "1", "-g", `Killed process ${pid} `) !== "";
  const crashed = EXIT_CODE === "exited" || FAULTS.includes(EXIT_STATUS);
  const workerEnd: WorkerEnd = outOfMemory ? "out_of_memory" : crashed ? "crashed" : "killed";

  const message = [
    `The worker ended without a report: ${SERVICE_RESULT}, ${EXIT_CODE} ${EXIT_STATUS}.`,
    log("-k", "-n", "1", "-g", OOM).slice(0, 300),
    log("-u", "anvil-worker", "-n", "6").slice(-600),
  ];
  await anvilClient(address).leave(token, {
    message: redactor([token]).clean(message.filter(Boolean).join("\n")),
    lost: true,
    workerEnd,
  });
}
