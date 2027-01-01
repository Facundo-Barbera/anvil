// What touches the files of OpenCode in the home of the agent. The worker starts it as the agent, because the agent can
// change those files and root should not follow them. Arguments: what to do, the database, and the session to look for.
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";

const [what, file = "", session = ""] = process.argv.slice(2);

const LOGINS = [".config/opencode", ".local/share/opencode/auth.json", ".local/share/opencode/account.json", ".local/share/opencode/mcp-auth.json"];
const LOGIN_TABLES = ["credential", "account_state", "account", "control_account", "env_secret"];

function open() {
  const database = new DatabaseSync(file);
  database.exec("pragma busy_timeout = 10000");
  return database;
}

// A saved login would count before the key of the turn, so none is left.
async function forget() {
  for (const entry of LOGINS) await rm(path.join(homedir(), entry), { recursive: true, force: true });
  if (!existsSync(file)) return;
  const database = open();
  const tables = new Set(database.prepare("select name from sqlite_master where type = 'table'").all().map(({ name }) => name));
  for (const table of LOGIN_TABLES) if (tables.has(table)) database.exec(`delete from "${table}"`);
  database.close();
}

// How many messages the session holds that its agent did not read yet.
function waiting() {
  const database = open();
  if (!database.prepare("select 1 from session_v2 where id = ?").get(session)) throw new Error("OpenCode does not have this session");
  const { count } = database.prepare("select count(*) as count from session_inbox where session_id = ?").get(session) as { count: number };
  database.close();
  process.stdout.write(String(count));
}

// SQLite makes the copy itself, so it is whole also while OpenCode writes.
async function copy() {
  const folder = await mkdtemp(path.join(tmpdir(), "opencode-"));
  try {
    const copied = path.join(folder, "copy.db");
    const database = open();
    database.prepare("vacuum into ?").run(copied);
    database.close();
    await pipeline(createReadStream(copied), createGzip(), process.stdout);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function put() {
  await mkdir(path.dirname(file), { recursive: true });
  for (const old of [file, `${file}-wal`, `${file}-shm`]) await rm(old, { force: true });
  await pipeline(process.stdin, createGunzip(), createWriteStream(`${file}.partial`));
  await rename(`${file}.partial`, file);
}

const actions: Record<string, () => unknown> = { forget, waiting, copy, put };
await actions[what ?? ""]!();
