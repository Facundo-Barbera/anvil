import { models, type ModelChoice } from "@anvil/protocol";
import type { ModelUse } from "@anvil/server/threads/types";

export const inWords = ({ model, effort, fast }: ModelChoice) => [models[model].name, effort, ...(fast ? ["fast"] : [])].join(", ");

// One that nobody chooses here, such as that of a helper of the agent, keeps the name Claude gives it.
export const nameOfModel = (id: string) => Object.values(models).find((model) => model.id === id)?.name ?? id;

export const usedInWords = ({ model, effort, fast, account }: ModelUse) =>
  [nameOfModel(model), effort, fast && "fast", account].filter(Boolean).join(", ");

export const tokens = (count: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(count);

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

// What the model would cost at the API. Some calls cost more than anvil knows.
export const modelUsd = (amount: number, lessExact: number) => (lessExact ? `at least ${usd(amount)}` : usd(amount));

export const totalMs = (turns: { ms: number | null }[]) => turns.reduce((total, { ms }) => total + (ms ?? 0), 0);

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}
