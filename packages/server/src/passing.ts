import { outageOf, RepositoryError } from "@anvil/protocol";

// About this moment and not about what was asked: the same question can work later.
export class PassingError extends Error {}

// Lost connections, conflicts between transactions, no resources, a statement that was canceled, and a lock that did not come.
const PASSING_IN_DATABASE = /^(08|40|53|57)|^55P03$/;
// Five characters, and one is a digit, which no code of a broken connection has.
const OF_DATABASE = /^(?=.*\d)[0-9A-Z]{5}$/;

type Said = { code?: string; message?: string; detail?: string };

// Whether the connection broke before there was an answer. Without one in time the database can still be busy with it.
export const isLost = (error: unknown) =>
  /^(ECONN[A-Z]+|EPIPE)$/.test((error as Said).code ?? "") || /^Connection terminated/.test((error as Said).message ?? "");

// What the database said no to, or that it did not answer. `rule` is what a function of ours raised.
export class DatabaseError extends Error {
  readonly code: string | null;
  readonly rule: string;
  readonly detail: string | null;
  readonly passes: boolean;

  constructor(what: string, cause: unknown) {
    const { code = "", message = "unknown", detail } = (cause ?? {}) as Said;
    const known = OF_DATABASE.test(code) ? code : null;
    super(`${what} failed: ${known ?? "the database did not answer"}`);
    this.name = "DatabaseError";
    this.code = known;
    this.rule = known ? message : "";
    // For any other error it is the whole row, which can have a secret.
    this.detail = known === "P0001" ? (detail ?? null) : null;
    this.passes = known === null || PASSING_IN_DATABASE.test(known);
    if (known === null) console.error(`${what}: ${message}`);
  }
}

// What a rule of the database said no with. Every other error is thrown again.
export function refusalOf(error: unknown) {
  if (error instanceof DatabaseError && error.code) return error;
  throw error;
}

// Why it did not work now, or null for a failure that would only come again.
export function passingReason(error: unknown): string | null {
  if (error instanceof PassingError || (error instanceof DatabaseError && error.passes)) return error.message;
  if (error instanceof RepositoryError) {
    const passes = error.code === "unavailable" || error.code === "token_expired";
    return passes ? error.message : null;
  }
  const outage = outageOf(error);
  return outage && `A service that anvil needs did not answer: ${outage}`;
}
