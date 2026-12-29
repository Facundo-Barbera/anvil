import { setTimeout as sleep } from "node:timers/promises";
import type { Worker } from "@/lib/contracts/pr4";
import type { FakeCore } from "./core";
import { play } from "./scripts";

const TURN_MS = 400;

export class FakeWorker implements Worker {
  constructor(private readonly core: FakeCore) {}

  async run(threadId: string) {
    const run = this.core.claim(threadId);
    if (!run) return;
    await sleep(TURN_MS);
    this.core.report(run, play(run));
  }
}
