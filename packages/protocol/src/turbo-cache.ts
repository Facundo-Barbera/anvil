// What turbo built, shared by the machines of threads and CI. CI and each person write to a folder of their own.
// Everybody reads that of CI, and nobody that of another person, because a thread runs whatever its agent wants.
export const turboCache = {
  bucket: "anvil-turbo-cache-800407728644",
  region: "us-east-1",
  keySecret: "anvil/turbo-cache-key",
  keptDays: 14,
} as const;

export type TurboWriter = "ci" | `threads/${string}`;
