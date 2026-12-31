// What turbo built, shared by the machines of threads and CI. Each of the two writes to a folder of its own: CI never
// reads what a thread wrote, because a thread runs whatever its agent wants.
export const turboCache = {
  bucket: "anvil-turbo-cache-800407728644",
  region: "us-east-1",
  keySecret: "anvil/turbo-cache-key",
  keptDays: 14,
} as const;

export type TurboWriter = "ci" | "threads";
