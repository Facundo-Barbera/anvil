import type { Model } from "@anvil/protocol";

export const models: Record<Model, { name: string; use: string }> = {
  sonnet: { name: "Sonnet 5.6", use: "simple work" },
  opus: { name: "Opus 5.6", use: "complex work" },
};

// `exact` is for what still goes on: it always has its seconds, so that a person sees it move.
export function duration(ms: number, exact = false) {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60 && (exact || (minutes < 10 && seconds % 60))) return `${minutes} min ${seconds % 60} s`;
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest || exact ? ` ${rest} min` : ""}${exact ? ` ${seconds % 60} s` : ""}`;
}

export const usd = (amount: number) => (amount > 0 && amount < 0.01 ? "less than $0.01" : `$${amount.toFixed(2)}`);

export const totalMs = (turns: { ms: number | null }[]) => turns.reduce((total, { ms }) => total + (ms ?? 0), 0);

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}
