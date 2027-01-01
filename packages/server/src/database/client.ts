import "server-only";
import type { DatabaseReply } from "@anvil/protocol";
import { DatabaseError, isLost } from "../passing";
import { awsAccess, invoker } from "../router/aws";
import { timed } from "../timing";
import { tellTrouble } from "../trouble";
import { functions } from "./schema";
import type { Sql } from "./sql";

// A question takes well under a second. One this slow is something that a person notices.
const SLOW_MS = 3_000;

let inside: ReturnType<typeof invoker> | undefined;

// A function of AWS in the network of RDS has no way to the internet, which the backend needs. So the backend stays outside, and
// asks the one named here, which is inside and does nothing else.
async function asked(question: Sql): Promise<unknown[]> {
  const name = process.env.DATABASE_FUNCTION;
  if (!name) return (await import("./connection")).run(question);
  const reply = (await (inside ??= invoker(awsAccess(), name)).ask(question)) as DatabaseReply | null;
  if (!reply) throw new Error("The database function did not answer");
  if ("error" in reply) throw Object.assign(new Error(reply.error.message), reply.error);
  return reply.rows;
}

// What starts like this reads and nothing else. A function of the database can change something, and is called by its whole name.
const reads = ({ text }: Sql) => /^\s*select\b/.test(text) && !text.includes("public.");

// The rows that a question answers, or an error that says what was asked and never what was sent, which can be a secret. What
// was not answered in time is not asked again here, because that makes a slow moment longer for everyone.
export async function rows<T>(what: string, question: Sql): Promise<T[]> {
  const from = performance.now();
  let failed = false;
  try {
    return (await asked(question).catch((error) => {
      if (!reads(question) || !isLost(error)) throw error;
      timed.again();
      return asked(question);
    })) as T[];
  } catch (cause) {
    const error = new DatabaseError(what, cause);
    failed = error.passes;
    throw error;
  } finally {
    const ms = performance.now() - from;
    timed.call(ms);
    if (failed || ms > SLOW_MS) tellTrouble();
  }
}

// Its only row, or null.
export const row = async <T>(what: string, question: Sql): Promise<T | null> => (await rows<T>(what, question))[0] ?? null;

type Functions = typeof functions;
type Name = keyof Functions;
type Args<Of extends Name> = { [Arg in keyof Functions[Of]["args"]]?: unknown };

// Calls a function of the database by the names of what it takes. One that is undefined gets the default of the function. The
// answer comes as JSON, so a row has the names of its columns.
export async function call<T, Of extends Name = Name>(name: Of, args: Args<Of>, what: string = name): Promise<T> {
  const { answers, args: types } = functions[name];
  const values: unknown[] = [];
  const given = Object.entries(args).flatMap(([arg, value]) => {
    if (value === undefined) return [];
    const type = (types as Record<string, string>)[arg];
    if (!type) throw new Error(`${name} takes no ${arg}`);
    return [`${arg} => $${values.push(value !== null && type.startsWith("json") ? JSON.stringify(value) : value)}::${type}`];
  });
  const called = `public.${name}(${given.join(", ")})`;
  const text = {
    nothing: `select null as answer from (select ${called}) done`,
    value: `select to_json(${called}) as answer`,
    rows: `select coalesce(json_agg(answer), '[]') as answer from ${called} answer`,
  }[answers];
  return (await row<{ answer: T }>(what, { text, values }))!.answer;
}
