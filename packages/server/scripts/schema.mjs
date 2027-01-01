// Writes src/database/schema.ts from a database that has every migration. Run it after a migration changed a function that
// anvil calls: DATABASE_URL=... node packages/server/scripts/schema.mjs
import { writeFile } from "node:fs/promises";
import process from "node:process";
import { URL } from "node:url";
import pg from "pg";

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
// Those that take a row are columns of a question, and the ones of a trigger are called by nobody.
const { rows } = await client.query(`
  select p.proname as name, p.proretset as "set", p.prorettype = 'void'::regtype as nothing,
    coalesce((select json_agg(json_build_array(p.proargnames[i], format_type(p.proargtypes[i - 1], null)) order by i)
      from generate_series(1, p.pronargs) i), '[]') as args
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace and p.prorettype <> 'trigger'::regtype and not exists (
    select 1 from unnest(p.proargtypes) a join pg_type t on t.oid = a where t.typtype = 'c')
  order by p.proname`);
await client.end();

const line = ({ name, set, nothing, args }) =>
  `  ${name}: { answers: "${nothing ? "nothing" : set ? "rows" : "value"}", args: {${args.map(([arg, type]) => ` ${arg}: "${type}"`).join(",")}${args.length ? " " : ""}} },`;

await writeFile(
  new URL("../src/database/schema.ts", import.meta.url),
  `// Written by scripts/schema.mjs from the migrations. Not edited by hand.
// What each function of the database takes, and whether it answers with one value, with rows or with nothing.
export const functions = {
${rows.map(line).join("\n")}
} as const;
`,
);
