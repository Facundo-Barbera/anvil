// Issues a bot token without the Bots page, as the owner, and keeps it only in AWS Secrets Manager.
// The Issue bot token workflow runs it with the database and AWS access it needs.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({ options: { write: { type: "string" }, only: { type: "boolean" } }, allowPositionals: true });
const [written, secretId] = positionals;
// The same handle as botHandle of the website.
const bot = written?.trim().toLowerCase().replace(/\s+/g, "-");
if (!bot || !secretId || (values.only && !values.write)) {
  throw new Error("Usage: node scripts/issue-bot-token.mjs <botName> <secretId> [--write <owner/repo> [--only]]");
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
      if (!/** @type {{ stderr: string }} */ (error).stderr.includes("ResourceNotFoundException")) throw error;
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

// The same functions the Bots page calls, as the admin and with a passkey that was used just now.
sql(
  `begin;
select user_id as owner from public.people where is_admin \\gset
insert into public.clients (owner_id, name) values (:'owner', :'bot') on conflict (owner_id, name) do nothing;
select id as client from public.clients where owner_id = :'owner' and name = :'bot' \\gset
select public.issue_client_token(p_owner => :'owner', p_client => :'client', p_hash => :'hash', p_hint => :'hint', p_passkey_at => clock_timestamp());
${
  values.write
    ? `select id as project from public.projects where owner_id = :'owner' and repository = :'repository' \\gset
select public.grant_repository_write(p_owner => :'owner', p_project => :'project', p_client => :'client', p_expires_at => null, p_passkey_at => clock_timestamp()) where public.active_write_grant(:'project', :'client') is null;`
    : ""
}
${
  // A token that reaches only some projects has a name, here the one of its bot.
  values.only
    ? `update public.client_tokens set revoked_at = clock_timestamp() where client_id = :'client' and name = :'bot' and issued_by is null and revoked_at is null;
update public.client_tokens set name = :'bot', project_ids = array[:'project'::uuid] where token_hash = :'hash';`
    : ""
}
commit;`,
  {
    bot,
    hash: createHash("sha256").update(token).digest("hex"),
    hint: token.slice(-4),
    repository: values.write ?? "",
  },
);

console.log(`${bot}: token stored in ${secretId}, valid for 90 days${values.write ? `, can write to ${values.write}` : ""}${values.only ? " and reaches nothing else" : ""}`);
