import "server-only";
import type { Services } from "@/lib/contracts/pr4";
import { connection } from "@/lib/router/server";
import { botThreads } from "./threads";

export function services(): Services {
  const connected = connection();
  return {
    threads: botThreads(),
    worker: connected && { run: () => connected.router.dispatch() },
  };
}
