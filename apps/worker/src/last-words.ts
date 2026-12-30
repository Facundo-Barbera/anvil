import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { anvilClient, TOKEN_FILE } from "./anvil.js";
import { redactor } from "./redact.js";

const OOM = "Out of memory|oom-kill";

function journal(...args: string[]) {
  try {
    return execFileSync("journalctl", ["-b", "-q", "-o", "short-iso", "--no-hostname", ...args], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

// systemd runs this whenever the worker ends. The file is still there only if the worker could not leave by itself.
const saved = await readFile(TOKEN_FILE, "utf8").catch(() => null);
if (saved) {
  const { address, token } = JSON.parse(saved) as { address: string; token: string };
  const { SERVICE_RESULT, EXIT_CODE, EXIT_STATUS } = process.env;
  const message = [
    `The worker ended without a report: ${SERVICE_RESULT}, ${EXIT_CODE} ${EXIT_STATUS}.`,
    journal("-k", "-n", "1", "-g", OOM).slice(0, 300),
    journal("-u", "anvil-worker", "-n", "6").slice(-600),
  ];
  await anvilClient(address).leave(token, redactor([token])(message.filter(Boolean).join("\n")), true);
}
