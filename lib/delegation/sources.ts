import "server-only";
import type { Directory, ThreadSource } from "@/lib/contracts/pr7";

export const threads: ThreadSource = {
  list: async () => [],
  get: async () => null,
  latestPlan: async () => null,
};

export const directory: Directory = {
  projects: async () => [],
  bots: async () => [],
};
