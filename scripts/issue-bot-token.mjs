// Issues a bot token without the Bots page, as the owner, and keeps it only in AWS Secrets Manager.
// The Issue bot token workflow runs it with the database and AWS access it needs.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const E2E = "e2e@anvil.bixku.dev";

const { values, positionals } = parseArgs({ options: { write: { type: "string" } }, allowPositionals: true });
const [written, secretId] = positionals;
// The same handle as botHandle of the website.
const bot = written?.trim().toLowerCase().replace(/\s+/g, "-");
if (!bot || !secretId) {
  throw new Error("Usage: node scripts/issue-bot-token.mjs <botName> <secretId> [--write <owner/repo>]");
}

const sql = (query, variables = {}) =>
  execFileSync(
    "psql",
    ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", ...Object.entries(variables).flatMap(([key, value]) => ["-v", `${key}=${value}`])],
    { input: query, encoding: "utf8" },
  ).trim();

const aws = (...args) =>
  execFileSync("aws", ["secretsmanager", ...args, "--region", "us-east-1"], { encoding: "utf8", stdio: "pipe" });

function store(token) {
  const directory = mkdtempSync(join(tmpdir(), "bot-token-"));
  try {
    const file = join(directory, "token");
    writeFileSync(file, token, { mode: 0o600 });
    try {
      aws("put-secret-value", "--secret-id", secretId, "--secret-string", `file://${file}`);
    } catch (error) {
      if (!error.stderr.includes("ResourceNotFoundException")) throw error;
      aws("create-secret", "--name", secretId, "--secret-string", `file://${file}`);
    }
  } finally {
    rmSync(directory, { recursive: true });
  }
}

const token = `anvil_${randomBytes(32).toString("base64url")}`;
if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${token}`);

// Fail before the secret changes if the database cannot be reached.
sql("select 1;");
store(token);

// The same functions the Bots page calls, with the claims of an owner who just used their passkey.
sql(
  `begin;
select distinct u.id as owner, u.email from public.projects p join auth.users u on u.id = p.owner_id
where u.email <> :'e2e' \\gset
select set_config('request.jwt.claims', json_build_object('sub', :'owner', 'email', :'email',
  'amr', json_build_array(json_build_object('method', 'passkey', 'timestamp', extract(epoch from clock_timestamp()))))::text, true);
insert into public.clients (owner_id, name) values (:'owner', :'bot') on conflict (owner_id, name) do nothing;
select id as client from public.clients where owner_id = :'owner' and name = :'bot' \\gset
select public.issue_client_token(:'client', :'hash', :'hint');
${
  values.write
    ? `select id as project from public.projects where owner_id = :'owner' and repository = :'repository' \\gset
select public.grant_repository_write(:'project', :'client') where public.active_write_grant(:'project', :'client') is null;`
    : ""
}
commit;`,
  {
    e2e: E2E,
    bot,
    hash: createHash("sha256").update(token).digest("hex"),
    hint: token.slice(-4),
    repository: values.write ?? "",
  },
);

console.log(`${bot}: token stored in ${secretId}, valid for 90 days${values.write ? `, can write to ${values.write}` : ""}`);
