import type { Services } from "@/lib/contracts/pr4";
import { FakeCore } from "./core";
import { fakeBots } from "./bots";
import { FakeWorker } from "./worker";

const KEY = Symbol.for("anvil.fake-services");
const shared = globalThis as typeof globalThis & { [KEY]?: Services };

export function fakeServices(): Services {
  if (!shared[KEY]) {
    const { tokens, delegations } = fakeBots(process.env.ANVIL_FAKE_BOTS);
    const threads = new FakeCore(delegations);
    shared[KEY] = { tokens, threads, worker: new FakeWorker(threads) };
  }
  return shared[KEY];
}
