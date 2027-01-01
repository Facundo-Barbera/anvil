import "server-only";
import { flowsName, type FlowsRequest, type Wake } from "@anvil/protocol";
import { waitUntil } from "@vercel/functions";
import { awsAccess, invoker } from "./router/aws";

type Work = () => Promise<unknown>;

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : "unknown");
const safely = (work: Work) => work().catch((error) => console.error("What goes on after an answer failed", reasonOf(error)));

let onAws = false;
// Only the flows function has it. It does by itself what everybody else asks it for.
let onWake: ((wake: Wake) => Promise<unknown>) | undefined;
// AWS stops a function as soon as its handler returns, so what goes on after an answer is kept here until it is done.
const waiting: Work[] = [];
const running = new Set<Promise<unknown>>();
let answered = false;

function begin(work: Work) {
  const done: Promise<unknown> = safely(work).finally(() => running.delete(done));
  running.add(done);
}

export function hostOnAws(wakes?: (wake: Wake) => Promise<unknown>) {
  onAws = true;
  onWake = wakes;
}

// Everything that was left for later, and what that left in turn. A function of AWS answers one request at a time.
export async function finishLater() {
  answered = true;
  waiting.splice(0).forEach(begin);
  while (running.size) await Promise.all(running);
  answered = false;
}

// Goes on without holding back the answer.
export function later(work: Work) {
  if (!onAws) waitUntil(safely(work));
  else if (answered) begin(work);
  else waiting.push(work);
}

// Flows, threads and webhooks that may have something to do now. The flows function does it, wherever this is called, and
// nobody waits for it.
export const flowsFunction = () => process.env.ANVIL_FLOWS_NAME ?? flowsName;

export function wake(what: Wake) {
  const here = onWake;
  const request: FlowsRequest = { wake: what };
  later(() => (here ? here(what) : invoker(awsAccess(), flowsFunction()).send(request)));
}
