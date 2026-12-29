import "server-only";
import type { Services } from "@/lib/contracts/pr4";
import { botThreads } from "./threads";

export function services(): Services {
  return { threads: botThreads(), worker: null };
}
