import "server-only";
import { row, rows } from "./database/client";
import { sql } from "./database/sql";

type Person = { is_test: boolean; github_login: string | null; email: string | null };

// Null for somebody who signed in and has no row, and so cannot use anvil.
export const findPerson = (id: string) => row<Person>("Loading the person", sql`select is_test, github_login, email from people where user_id = ${id}`);

// People are found only by their number on GitHub.
export const personOnGitHub = (gitHubId: number) =>
  row<{ user_id: string; email: string | null }>("Looking for the person", sql`select user_id, email from people where github_id = ${gitHubId}`);

export const addPerson = ({ userId, gitHubId, login, email }: { userId: string; gitHubId: number; login: string; email: string }) =>
  rows("Storing the person", sql`
    insert into people (user_id, github_id, github_login, email) values (${userId}, ${gitHubId}, ${login}, ${email}) on conflict (user_id) do nothing`);

// From here on GitHub says what they reach, and no longer the accounts from before.
export const keepLogin = (id: string, login: string) =>
  rows("Updating the person", sql`update people set github_login = ${login}, legacy_accounts = '{}', updated_at = now() where user_id = ${id}`);
