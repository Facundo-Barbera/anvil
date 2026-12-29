import "server-only";
import type { Services } from "@/lib/contracts/pr4";
import { fakeServices } from "@/lib/workers/fake";

export function services(): Services | null {
  if (process.env.ANVIL_FAKE_WORKER !== "1" || process.env.VERCEL) return null;
  return fakeServices();
}
