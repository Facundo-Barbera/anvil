import { rm } from "node:fs/promises";
import { backup, DatabaseSync } from "node:sqlite";

// Runs as the agent, because the database of OpenCode is in its home and the agent can put anything in its place.
const LOGINS = ["credential", "account", "account_state", "control_account", "env_secret"];

const [action, file, target] = process.argv.slice(2) as [string, string, string];
const database = new DatabaseSync(file, { timeout: 10_000 });
if (action === "copy") {
  await rm(target, { force: true });
  await backup(database, target);
}
// A login that OpenCode saved would outrank the key of the account.
if (action === "forget") {
  const tables = database.prepare("select name from sqlite_master where type = 'table'").all().map(({ name }) => name);
  for (const table of LOGINS) if (tables.includes(table)) database.exec(`delete from "${table}"`);
}
database.close();
