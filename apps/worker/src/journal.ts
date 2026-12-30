import { execFileSync } from "node:child_process";

export function journal(...args: string[]) {
  try {
    return execFileSync("journalctl", ["-q", "--no-hostname", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}
