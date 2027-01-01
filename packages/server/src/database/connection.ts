import "server-only";
import { Signer } from "@aws-sdk/rds-signer";
import pg from "pg";
import { awsAccess } from "../router/aws";
import { certificates } from "./certificates";
import { types } from "./columns";
import type { Sql } from "./sql";

// Each question that the database has at the same moment as others takes a process of its own there. A function of AWS answers
// one request at a time, so there it is one, and a page that asks many things at once asks two at a time.
const AT_ONCE = process.env.AWS_LAMBDA_FUNCTION_NAME ? 1 : 2;
// The database gives up before whoever asked does.
const GIVES_UP_MS = 8_000;
const LOST_MS = 10_000;
// A function of AWS stands still between two requests, and its connection can end meanwhile without it noticing.
const IDLE_MS = 30_000;

// RDS takes a token that is signed here instead of a password. Any other database is DATABASE_URL.
function place(): pg.PoolConfig {
  const { DATABASE_URL: url, DATABASE_HOST: host, DATABASE_NAME: database, DATABASE_USER: user = "" } = process.env;
  const ssl = { ca: certificates };
  if (host) {
    const signer = new Signer({ ...awsAccess(), hostname: host, port: 5432, username: user });
    return { host, port: 5432, user, password: () => signer.getAuthToken(), database, ssl };
  }
  if (url) {
    const { hostname, port, username, password, pathname } = new URL(url);
    const isHere = ["localhost", "127.0.0.1"].includes(hostname);
    return { host: hostname, port: Number(port || 5432), user: decodeURIComponent(username), password: decodeURIComponent(password), database: pathname.slice(1), ssl: !isHere && ssl };
  }
  throw new Error("DATABASE_HOST or DATABASE_URL is missing");
}

let pool: pg.Pool | undefined;

function connections() {
  if (pool) return pool;
  pool = new pg.Pool({
    ...place(),
    types,
    max: AT_ONCE,
    idleTimeoutMillis: IDLE_MS,
    // A function of AWS only ends its answer when nothing is left to wait for, and a connection that rests is nothing.
    allowExitOnIdle: true,
    connectionTimeoutMillis: LOST_MS,
    query_timeout: LOST_MS,
    statement_timeout: GIVES_UP_MS,
    application_name: process.env.AWS_LAMBDA_FUNCTION_NAME ?? "anvil-web",
  });
  // The next question gets another connection.
  pool.on("error", (error) => console.warn(`A connection to the database ended: ${error.message}`));
  return pool;
}

const usedAt = new WeakMap<pg.PoolClient, number>();

async function connected() {
  for (;;) {
    const client = await connections().connect();
    if (Date.now() - (usedAt.get(client) ?? Date.now()) < IDLE_MS) return client;
    client.release(true);
  }
}

// Asks the database itself. Only who is in its network can.
export async function run({ text, values }: Sql): Promise<unknown[]> {
  const client = await connected();
  try {
    const { rows } = await client.query(text, values);
    usedAt.set(client, Date.now());
    client.release();
    return rows;
  } catch (error) {
    // One without an answer may still be busy with the question.
    client.release(!(error instanceof pg.DatabaseError));
    throw error;
  }
}
