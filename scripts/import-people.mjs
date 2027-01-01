// Makes a user of Cognito for everybody in the database who has none, with the id that they have there, so that nothing in the
// database changes. It sends no email. It goes away once the sign-in has moved. Run it with the PG* variables of the database:
// bash scripts/with-database.sh anvil node scripts/import-people.mjs
import { execFileSync } from "node:child_process";
import { sql } from "./production.mjs";

const aws = (...args) => JSON.parse(execFileSync("aws", ["--region", "us-east-1", "--output", "json", ...args], { encoding: "utf8" }) || "null");
const { UserPools } = aws("cognito-idp", "list-user-pools", "--max-results", "60");
const pool = UserPools.find(({ Name }) => Name === "anvil").Id;
const known = new Set(aws("cognito-idp", "list-users", "--user-pool-id", pool).Users.map(({ Username }) => Username));
const people = JSON.parse(sql("select coalesce(json_agg(json_build_object('id', user_id, 'email', email)), '[]') from public.people;"));

let made = 0;
for (const { id, email } of people) {
  if (known.has(id)) continue;
  if (!email) throw new Error(`${id} has no address`);
  const attributes = JSON.stringify([{ Name: "email", Value: email }, { Name: "email_verified", Value: "true" }]);
  aws("cognito-idp", "admin-create-user", "--user-pool-id", pool, "--username", id, "--message-action", "SUPPRESS", "--user-attributes", attributes);
  made += 1;
}
console.log(`${people.length} people in the database, ${made} new in ${pool}, ${people.length - made} there from before`);
