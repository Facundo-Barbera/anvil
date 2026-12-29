import type { Model } from "@anvil/protocol";

export const models: Record<Model, { name: string; use: string }> = {
  sonnet: { name: "Sonnet 5.6", use: "simple work" },
  opus: { name: "Opus 5.6", use: "complex work" },
};

export function duration(ms: number) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "under 1 min";
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

export const usd = (amount: number) => (amount > 0 && amount < 0.01 ? "under $0.01" : `$${amount.toFixed(2)}`);

export const totalMs = (turns: { ms: number }[]) => turns.reduce((total, { ms }) => total + ms, 0);

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}
