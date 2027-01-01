#!/bin/bash
# Copies what Supabase knows about sign-in to AWS Secrets Manager, under anvil/auth/, and its tables also to the bucket of
# backups. It only reads from Supabase, and prints names and sizes, never a value.
set -euo pipefail
umask 077
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
bucket="s3://anvil-backups-800407728644/auth/$(date -u +%Y%m%dT%H%M%SZ)"

store() {
  local name="anvil/auth/$1" file=$2
  if aws secretsmanager describe-secret --secret-id "$name" > /dev/null 2>&1; then
    aws secretsmanager put-secret-value --secret-id "$name" --secret-binary "fileb://$file" > /dev/null
  else
    aws secretsmanager create-secret --name "$name" --secret-binary "fileb://$file" > /dev/null
  fi
  echo "stored $name ($(stat -c %s "$file") bytes)"
}

# A secret holds 64 KB, so what is larger is in parts, in order.
store_large() {
  gzip -9 < "$2" > "$work/large.gz"
  rm -f "$work"/part-*
  split -b 60000 -d -a 2 "$work/large.gz" "$work/part-"
  for part in "$work"/part-*; do store "$1.gz.${part##*-}" "$part"; done
}

ask() {
  printf 'header = "Authorization: Bearer %s"\n' "$SUPABASE_ACCESS_TOKEN" |
    curl --config - --silent --show-error --output "$work/answer.json" --write-out '%{http_code}' "https://api.supabase.com/v1/$1"
}

project="projects/$REF"
while read -r name path; do
  status="$(ask "$path")" || status=000
  if [ "$status" = 200 ]; then
    store "$name" "$work/answer.json"
    [ "$name" != project ] || org="$(jq -r .organization_id "$work/answer.json")"
  else
    echo "::warning::$name answered HTTP $status"
  fi
done <<LIST
project $project
config $project/config/auth
signing-keys $project/config/auth/signing-keys
legacy-signing-key $project/config/auth/signing-keys/legacy
third-party $project/config/auth/third-party-auth
sso $project/config/auth/sso/providers
api-keys $project/api-keys?reveal=true
legacy-api-keys $project/api-keys/legacy
postgrest $project/postgrest
postgres-config $project/config/database/postgres
addons $project/billing/addons
custom-hostname $project/custom-hostname
network $project/network-restrictions
LIST
status="$(ask "organizations/$org")"
if [ "$status" = 200 ]; then store organization "$work/answer.json"; else echo "::warning::organization answered HTTP $status"; fi

pg() { docker run --rm -i --network host -e PGHOST -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGSSLMODE postgres:17 "$@"; }

# Everything, also the log of sign-ins, in the bucket. Without that log it fits in secrets.
pg pg_dump --schema=auth --no-owner > "$work/auth.sql"
pg pg_dump --schema=auth --no-owner --exclude-table-data=auth.audit_log_entries > "$work/auth-small.sql"
gzip -9 < "$work/auth.sql" > "$work/auth.sql.gz"
aws s3 cp --only-show-errors "$work/auth.sql.gz" "$bucket/auth.sql.gz"
echo "auth schema: $(stat -c %s "$work/auth.sql") bytes, in the bucket"
store_large schema "$work/auth-small.sql"

pg psql -X -q -v ON_ERROR_STOP=1 > "$work/roles.json" -A -t <<'SQL'
select jsonb_pretty(jsonb_build_object(
  'roles', (select jsonb_agg(to_jsonb(r) - 'rolpassword') from pg_roles r where rolname !~ '^pg_'),
  'members', (select jsonb_agg(jsonb_build_object('role', roleid::regrole::text, 'member', member::regrole::text, 'admin', admin_option, 'inherit', inherit_option, 'set', set_option)) from pg_auth_members),
  'settings', (select jsonb_agg(jsonb_build_object('role', setrole::regrole::text, 'config', setconfig)) from pg_db_role_setting),
  'default_acl', (select jsonb_agg(jsonb_build_object('role', defaclrole::regrole::text, 'schema', defaclnamespace::regnamespace::text, 'type', defaclobjtype, 'acl', defaclacl::text)) from pg_default_acl),
  'extensions', (select jsonb_agg(jsonb_build_object('name', extname, 'version', extversion, 'schema', extnamespace::regnamespace::text)) from pg_extension),
  'schemas', (select jsonb_agg(jsonb_build_object('name', nspname, 'owner', nspowner::regrole::text, 'acl', nspacl::text)) from pg_namespace where nspname !~ '^pg_(toast|temp)'),
  'cron', (select jsonb_agg(to_jsonb(j)) from cron.job j),
  'settings_server', (select jsonb_object_agg(name, setting) from pg_settings where source <> 'default' and name !~ '(ssl|hba|file|directory|key)')
));
SQL
store_large roles.json "$work/roles.json"

pg psql -X -q -v ON_ERROR_STOP=1 <<'SQL'
\echo Version and size
select version(), pg_size_pretty(pg_database_size(current_database())) as size;
\echo Size by schema
select n.nspname, count(*) as tables, pg_size_pretty(sum(pg_total_relation_size(c.oid))) as size
from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'p') group by 1 order by sum(pg_total_relation_size(c.oid)) desc;
\echo Rows of sign-in
select relname, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from auth.%I', relname), false, true, '')))[1]::text::bigint as rows
from pg_class where relnamespace = 'auth'::regnamespace and relkind = 'r' order by 1;
\echo Extensions
select extname, extversion, extnamespace::regnamespace from pg_extension order by 1;
\echo Roles
select rolname, rolsuper, rolbypassrls, rolinherit, rolcanlogin from pg_roles where rolname !~ '^pg_' order by 1;
SQL
