import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

type Times = { calls: number; longest: number; again: number };

const times = new AsyncLocalStorage<Times>();
const born = Date.now();
let served = 0;

export const timed = {
  call(ms: number) {
    const current = times.getStore();
    if (!current) return;
    current.calls += 1;
    current.longest = Math.max(current.longest, ms);
  },
  again() {
    const current = times.getStore();
    if (current) current.again += 1;
  },
};

// Says in the answer itself where its time went, so that a slow one can be explained from the browser: how old this
// server is and how much it answered before, and what it asked of the database.
export async function withTimes(work: () => Promise<Response>) {
  const from = performance.now();
  const age = Date.now() - born;
  const before = served;
  served += 1;
  const current: Times = { calls: 0, longest: 0, again: 0 };
  const response = await times.run(current, work);
  const parts = [
    `total;dur=${Math.round(performance.now() - from)}`,
    `age;dur=${age}`,
    `before;desc="${before}"`,
    `calls;desc="${current.calls}"`,
    `longest;dur=${Math.round(current.longest)}`,
    `again;desc="${current.again}"`,
  ];
  response.headers.set("Server-Timing", parts.join(", "));
  return response;
}
